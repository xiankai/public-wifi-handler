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

func portalURL(bundleIDs: [String]) -> URL? {
  let apps = NSWorkspace.shared.runningApplications.filter { bundleIDs.contains($0.bundleIdentifier ?? "") }
  for app in apps {
    let element = AXUIElementCreateApplication(app.processIdentifier)
    let windows = attribute(element, kAXWindowsAttribute) as? [AXUIElement] ?? []
    for window in windows {
      if let url = webAreaURL(in: window), let scheme = url.scheme, scheme.hasPrefix("http") { return url }
    }
  }
  return nil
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
default:
  openClickTarget()
}
