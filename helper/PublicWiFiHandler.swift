import AppKit
import ApplicationServices
import CoreLocation
import CoreWLAN

let captiveBundleIDs = ["com.apple.CaptiveNetworkAssistant"]
let clickURLFile = FileManager.default.homeDirectoryForCurrentUser
  .appendingPathComponent("Library/Logs/public-wifi-handler.click-url")

func isTrusted(prompting: Bool) -> Bool {
  let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
  return AXIsProcessTrustedWithOptions([key: prompting] as CFDictionary)
}

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
  return value
}

func webAreaURL(in element: AXUIElement, depth: Int = 0) -> URL? {
  guard depth < 40 else { return nil }
  if attribute(element, kAXRoleAttribute) as? String == "AXWebArea",
     let url = attribute(element, kAXURLAttribute) as? URL {
    return url
  }
  let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
  for child in children {
    if let url = webAreaURL(in: child, depth: depth + 1) { return url }
  }
  return nil
}

func webArea(in element: AXUIElement, depth: Int = 0) -> AXUIElement? {
  guard depth < 40 else { return nil }
  if attribute(element, kAXRoleAttribute) as? String == "AXWebArea" { return element }
  let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
  for child in children {
    if let found = webArea(in: child, depth: depth + 1) { return found }
  }
  return nil
}

func captiveWindows(bundleIDs: [String]) -> [AXUIElement] {
  NSWorkspace.shared.runningApplications
    .filter { bundleIDs.contains($0.bundleIdentifier ?? "") }
    .flatMap { app -> [AXUIElement] in
      attribute(AXUIElementCreateApplication(app.processIdentifier), kAXWindowsAttribute) as? [AXUIElement] ?? []
    }
}

func portalURL(bundleIDs: [String]) -> URL? {
  for window in captiveWindows(bundleIDs: bundleIDs) {
    if let url = webAreaURL(in: window), let scheme = url.scheme, scheme.hasPrefix("http") { return url }
  }
  return nil
}

let controlRoles: Set<String> = ["AXButton", "AXLink", "AXCheckBox", "AXTextField", "AXTextArea", "AXPopUpButton", "AXComboBox"]

struct PortalPage {
  var controls: [AXUIElement] = []
  var texts: [String] = []
}

func text(_ element: AXUIElement, _ name: String) -> String {
  (attribute(element, name) as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
}

func childText(_ element: AXUIElement, depth: Int = 0) -> String {
  guard depth < 6 else { return "" }
  if attribute(element, kAXRoleAttribute) as? String == "AXStaticText" { return text(element, kAXValueAttribute) }
  let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
  return children.map { childText($0, depth: depth + 1) }.filter { !$0.isEmpty }.joined(separator: " ")
}

func label(of element: AXUIElement) -> String {
  rawLabel(of: element).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}

func rawLabel(of element: AXUIElement) -> String {
  for name in [kAXTitleAttribute, kAXDescriptionAttribute] {
    let value = text(element, name)
    if !value.isEmpty { return value }
  }
  if attribute(element, kAXRoleAttribute) as? String == "AXButton" {
    let value = text(element, kAXValueAttribute)
    if !value.isEmpty { return value }
  }
  return childText(element)
}

func collect(_ element: AXUIElement, into page: inout PortalPage, depth: Int = 0) {
  guard depth < 60 else { return }
  let role = attribute(element, kAXRoleAttribute) as? String ?? ""
  if controlRoles.contains(role) {
    page.controls.append(element)
    if role != "AXLink" { return }
  }
  if role == "AXStaticText" {
    let value = text(element, kAXValueAttribute)
    if !value.isEmpty { page.texts.append(value) }
  }
  let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
  for child in children { collect(child, into: &page, depth: depth + 1) }
}

func portalPage(bundleIDs: [String]) -> PortalPage? {
  for window in captiveWindows(bundleIDs: bundleIDs) {
    guard let area = webArea(in: window) else { continue }
    var page = PortalPage()
    collect(area, into: &page)
    return page
  }
  return nil
}

func inputType(_ element: AXUIElement) -> String {
  let subrole = attribute(element, kAXSubroleAttribute) as? String ?? ""
  if subrole == "AXSecureTextField" { return "password" }
  let type = text(element, "AXInputType").lowercased()
  return type.isEmpty ? "text" : type
}

func describe(_ element: AXUIElement, index: Int) -> [String: Any] {
  let role = attribute(element, kAXRoleAttribute) as? String ?? ""
  var entry: [String: Any] = [
    "index": index,
    "role": role,
    "label": label(of: element),
    "id": text(element, "AXDOMIdentifier"),
    "enabled": attribute(element, kAXEnabledAttribute) as? Bool ?? true,
  ]
  if role == "AXCheckBox" { entry["checked"] = (attribute(element, kAXValueAttribute) as? NSNumber)?.boolValue ?? false }
  if role == "AXTextField" || role == "AXTextArea" || role == "AXComboBox" {
    entry["type"] = inputType(element)
    entry["placeholder"] = text(element, kAXPlaceholderValueAttribute)
    entry["hasValue"] = !text(element, kAXValueAttribute).isEmpty
  }
  return entry
}

func pageJSON(_ page: PortalPage, url: URL?) -> String {
  let object: [String: Any] = [
    "url": url?.absoluteString ?? "",
    "bodyText": String(page.texts.joined(separator: " ").prefix(4000)),
    "controls": page.controls.enumerated().map { describe($0.element, index: $0.offset) },
  ]
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let json = String(data: data, encoding: .utf8) else { return "{}" }
  return json
}

func press(index: Int, expecting expected: String, bundleIDs: [String]) -> String {
  guard let page = portalPage(bundleIDs: bundleIDs) else { return "no_window" }
  guard index >= 0, index < page.controls.count else { return "no_control" }
  let control = page.controls[index]
  guard label(of: control) == expected else { return "page_changed" }
  return AXUIElementPerformAction(control, kAXPressAction as CFString) == .success ? "pressed" : "press_failed"
}

func openClickTarget() {
  guard let text = try? String(contentsOf: clickURLFile, encoding: .utf8),
        let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
        url.scheme != nil else { return }
  NSWorkspace.shared.open(url)
}

func value(after flag: String, in arguments: [String]) -> String? {
  guard let index = arguments.firstIndex(of: flag), index + 1 < arguments.count else { return nil }
  return arguments[index + 1]
}

final class LocationPermission: NSObject, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private var statusReported = false
  private var decided = false

  override init() {
    super.init()
    manager.delegate = self
    spinRunLoop(until: { self.statusReported }, timeout: 3)
  }

  var status: CLAuthorizationStatus { manager.authorizationStatus }

  var isAuthorized: Bool { status == .authorizedAlways }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    statusReported = true
    decided = manager.authorizationStatus != .notDetermined
  }

  func request(waitingUpTo timeout: TimeInterval) {
    guard status == .notDetermined else { return }
    manager.requestAlwaysAuthorization()
    spinRunLoop(until: { self.decided }, timeout: timeout)
  }

  private func spinRunLoop(until done: () -> Bool, timeout: TimeInterval) {
    let deadline = Date().addingTimeInterval(timeout)
    while !done() && Date() < deadline {
      RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.1))
    }
  }

  var statusName: String {
    switch status {
    case .authorizedAlways: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "not_determined"
    @unknown default: return "unknown"
    }
  }
}

func currentSSID() -> String? {
  CWWiFiClient.shared().interface()?.ssid()
}

let arguments = Array(CommandLine.arguments.dropFirst())

switch arguments.first {
case "--request-access":
  let location = LocationPermission()
  location.request(waitingUpTo: 150)
  let accessibility = isTrusted(prompting: true) ? "trusted" : "not_trusted"
  print("location=\(location.statusName) accessibility=\(accessibility)")
case "--ssid":
  let location = LocationPermission()
  guard location.isAuthorized else {
    print("location_\(location.statusName)")
    exit(2)
  }
  guard let ssid = currentSSID(), !ssid.isEmpty else {
    print("no_ssid")
    exit(1)
  }
  print("ssid=\(ssid)")
case "--check-access":
  let trusted = isTrusted(prompting: false)
  print(trusted ? "trusted" : "not_trusted")
  exit(trusted ? 0 : 2)
case "--portal-url":
  guard isTrusted(prompting: false) else {
    print("not_trusted")
    exit(2)
  }
  let bundleIDs = value(after: "--app", in: arguments).map { [$0] } ?? captiveBundleIDs
  guard let url = portalURL(bundleIDs: bundleIDs) else {
    print("no_url")
    exit(1)
  }
  print(url.absoluteString)
case "--window-controls":
  guard isTrusted(prompting: false) else {
    print("not_trusted")
    exit(2)
  }
  let bundleIDs = value(after: "--app", in: arguments).map { [$0] } ?? captiveBundleIDs
  guard let page = portalPage(bundleIDs: bundleIDs) else {
    print("no_window")
    exit(1)
  }
  print(pageJSON(page, url: portalURL(bundleIDs: bundleIDs)))
case "--press-control":
  guard isTrusted(prompting: false) else {
    print("not_trusted")
    exit(2)
  }
  let bundleIDs = value(after: "--app", in: arguments).map { [$0] } ?? captiveBundleIDs
  guard arguments.count >= 3, let index = Int(arguments[1]) else {
    print("usage")
    exit(64)
  }
  let answer = press(index: index, expecting: arguments[2], bundleIDs: bundleIDs)
  print(answer)
  exit(answer == "pressed" ? 0 : 1)
default:
  openClickTarget()
}
