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

let environment = ProcessInfo.processInfo.environment
let homeURL = FileManager.default.homeDirectoryForCurrentUser

func pathSetting(_ name: String, _ fallback: String) -> URL {
  if let value = environment[name], !value.isEmpty { return URL(fileURLWithPath: value) }
  return homeURL.appendingPathComponent(fallback)
}

let logDir = pathSetting("PUBLIC_WIFI_LOG_DIR", "Library/Logs")
let dataDir = pathSetting("PUBLIC_WIFI_DATA_DIR", "Library/Application Support/public-wifi-handler")
let configFile = pathSetting("PUBLIC_WIFI_CONFIG_FILE", ".config/public-wifi-handler/config")
let launcherCommand = pathSetting("PUBLIC_WIFI_COMMAND", ".local/bin/public-wifi-handler")
let statusFile = logDir.appendingPathComponent("public-wifi-handler.status")
let lastSuccessFile = logDir.appendingPathComponent("public-wifi-handler.last-success")
let lastPortalFile = logDir.appendingPathComponent("public-wifi-handler.last-url")
let logFile = logDir.appendingPathComponent("public-wifi-handler.log")
let capturesDir = logDir.appendingPathComponent("public-wifi-handler-captures")
let networksFile = dataDir.appendingPathComponent("networks.tsv")
let recipesDir = dataDir.appendingPathComponent("recipes")
let agentLabel = "com.\(NSUserName()).public-wifi-handler"
let staleAfter: TimeInterval = 150
let locationSettingsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices"
let accessibilitySettingsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"

func readText(_ url: URL) -> String {
  (try? String(contentsOf: url, encoding: .utf8)) ?? ""
}

func keyValues(_ text: String) -> [String: String] {
  var values: [String: String] = [:]
  for line in text.split(separator: "\n") {
    guard let equals = line.firstIndex(of: "=") else { continue }
    values[String(line[..<equals])] = String(line[line.index(after: equals)...])
  }
  return values
}

func configValues(_ text: String) -> [String: String] {
  var values: [String: String] = [:]
  for rawLine in text.split(separator: "\n") {
    var line = rawLine.trimmingCharacters(in: .whitespaces)
    if line.hasPrefix("#") { continue }
    if line.hasPrefix("export ") { line = String(line.dropFirst(7)) }
    guard let equals = line.firstIndex(of: "=") else { continue }
    var value = String(line[line.index(after: equals)...])
    if value.count >= 2, let first = value.first, first == value.last, first == "\"" || first == "'" {
      value = String(value.dropFirst().dropLast())
    }
    values[String(line[..<equals])] = value
  }
  return values
}

func modificationAge(_ url: URL) -> TimeInterval? {
  guard let date = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date else { return nil }
  return Date().timeIntervalSince(date)
}

func clockTime(_ timestamp: String?) -> String {
  guard let timestamp, let space = timestamp.firstIndex(of: " ") else { return "" }
  return String(timestamp[timestamp.index(after: space)...].prefix(5))
}

func relativeTime(epoch: String?) -> String {
  guard let epoch, let seconds = TimeInterval(epoch) else { return "" }
  let formatter = RelativeDateTimeFormatter()
  formatter.unitsStyle = .full
  return formatter.localizedString(for: Date(timeIntervalSince1970: seconds), relativeTo: Date())
}

func hostOf(_ address: String) -> String {
  URL(string: address)?.host ?? address
}

func keychainHasItem(service: String) -> Bool {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/security")
  process.arguments = ["find-generic-password", "-s", service]
  process.standardOutput = FileHandle.nullDevice
  process.standardError = FileHandle.nullDevice
  guard (try? process.run()) != nil else { return false }
  process.waitUntilExit()
  return process.terminationStatus == 0
}

enum Health {
  case online, working, paused, needsHand, offline, notRunning

  var symbols: [String] {
    switch self {
    case .online: return ["wifi"]
    case .working: return ["arrow.triangle.2.circlepath"]
    case .paused: return ["pause.circle"]
    case .needsHand: return ["wifi.exclamationmark", "exclamationmark.triangle"]
    case .offline, .notRunning: return ["wifi.slash"]
    }
  }
}

enum MenuAction {
  case checkNow, pauseHour, pauseNetwork, resume, forgetNetwork
  case openLog, openCaptures, openPortal, openLocationSettings, openAccessibilitySettings, quit
}

indirect enum Entry {
  case info(String)
  case action(String, MenuAction, Bool)
  case submenu(String, [Entry])
  case separator

  var textLines: [String] {
    switch self {
    case .info(let text): return [text]
    case .action(let title, _, let enabled): return ["[\(title)]" + (enabled ? "" : " (disabled)")]
    case .submenu(let title, let entries): return ["\(title) ▸"] + entries.flatMap(\.textLines).map { "  " + $0 }
    case .separator: return ["---"]
    }
  }
}

let needsHandReasons = [
  "generic_portal_backoff": "A portal it could not clear; it tries again in a few minutes",
  "portal_window_needs_accessibility": "Turn on Accessibility so it can read Apple's sign-in window",
  "portal_window_unidentified": "Finish it in Apple's sign-in window",
  "portal_detected_but_no_window": "Found a portal, but no sign-in window appeared",
  "native_popup_needs_accessibility_permission": "Turn on Accessibility so it can tap the portal",
  "native_popup_automation_failed": "Could not tap the portal",
  "native_popup_still_captive": "Tapped Accept, but the network still looks blocked",
  "matched_no_button": "Found the portal, but no button to press",
]

let successMethods = [
  "browser_accept_success": "cleared in the browser",
  "recipe_replay_success": "replayed a saved recipe",
  "usen_api_success": "Tully's/USEN local API",
  "direct_login_success": "direct login",
  "native_popup_success": "tapped Apple's sign-in window",
  "refreshed_saved_login": "refreshed a saved login",
]

struct Snapshot {
  var status: [String: String]
  var statusAge: TimeInterval?
  var lastSuccess: [String: String]
  var networks: String
  var recipeFiles: [String]
  var config: [String: String]
  var inboxTokenInKeychain: Bool
  var accessibilityAllowed: Bool
  var locationAllowed: Bool

  static func load(locationAllowed: Bool) -> Snapshot {
    let config = configValues(readText(configFile))
    let services = config["PUBLIC_WIFI_INBOX_KEYCHAIN_SERVICE"].map { [$0] } ?? ["public-wifi-handler-inbox", "annoying-wifi-inbox"]
    return Snapshot(
      status: keyValues(readText(statusFile)),
      statusAge: modificationAge(statusFile),
      lastSuccess: keyValues(readText(lastSuccessFile)),
      networks: readText(networksFile),
      recipeFiles: (try? FileManager.default.contentsOfDirectory(atPath: recipesDir.path)) ?? [],
      config: config,
      inboxTokenInKeychain: services.contains { !$0.isEmpty && keychainHasItem(service: $0) },
      accessibilityAllowed: isTrusted(prompting: false),
      locationAllowed: locationAllowed
    )
  }

  var result: String { status["result"] ?? "" }
  var network: String { status["ssid"].flatMap { $0 == "unknown" ? nil : $0 } ?? "unknown network" }

  var health: Health {
    if result.isEmpty { return .notRunning }
    if let age = statusAge, age > staleAfter { return .notRunning }
    if result == "paused" { return .paused }
    if result == "portal_detected" { return .working }
    if result == "no_portal_window" { return .offline }
    if result == "online_no_captive" || successMethods[result] != nil { return .online }
    return .needsHand
  }

  var headline: String {
    let time = clockTime(status["time"])
    switch health {
    case .notRunning:
      return result.isEmpty ? "Waiting for the first check" : "Agent not running · last check \(time)"
    case .paused:
      if let until = status["detail"]?.split(separator: "=").last, let epoch = TimeInterval(until) {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return "Paused until \(formatter.string(from: Date(timeIntervalSince1970: epoch)))"
      }
      return "Paused until you join another network"
    case .working: return "Clearing a portal · \(network)"
    case .offline: return "No internet and no sign-in page · \(network) · \(time)"
    case .online: return "Online · \(network) · \(time)"
    case .needsHand: return "Needs a hand · \(network) · \(time)"
    }
  }

  var reason: String? {
    guard health == .needsHand else { return nil }
    return needsHandReasons[result] ?? result.replacingOccurrences(of: "_", with: " ")
  }

  var lastPortalLine: String? {
    guard let method = lastSuccess["method"] else { return nil }
    let host = lastSuccess["host"].flatMap { $0 == "unknown" ? nil : $0 } ?? "a portal"
    let how = successMethods[method] ?? method
    return "Last portal: \(host) — \(how), \(relativeTime(epoch: lastSuccess["epoch"]))"
  }

  var networkKeys: [String] {
    var keys: [String] = []
    if let router = status["router"], router != "unknown", !router.isEmpty { keys.append("router:\(router)") }
    if let ssid = status["ssid"], ssid != "unknown", !ssid.isEmpty { keys.append("ssid:\(ssid)") }
    return keys
  }

  var rememberedPortals: [String] {
    var hosts: [String] = []
    for line in networks.split(separator: "\n") {
      let fields = line.split(separator: "\t", omittingEmptySubsequences: false)
      guard fields.count >= 2, networkKeys.contains(String(fields[0])) else { continue }
      let host = hostOf(String(fields[1]))
      if !hosts.contains(host) { hosts.append(host) }
    }
    return hosts
  }

  func recipeCount(host: String) -> Int {
    recipeFiles.filter { $0.hasPrefix("\(host)-") && $0.hasSuffix(".json") }.count
  }

  var modelSet: Bool {
    !(config["PUBLIC_WIFI_LLM_MODEL_PATH"] ?? "").isEmpty || !(config["PUBLIC_WIFI_LLM_URL"] ?? "").isEmpty
  }

  var inboxSet: Bool {
    !(config["PUBLIC_WIFI_INBOX_URL"] ?? "").isEmpty
      && (!(config["PUBLIC_WIFI_INBOX_TOKEN"] ?? "").isEmpty || inboxTokenInKeychain)
  }

  var entries: [Entry] {
    var entries: [Entry] = [.info(headline)]
    if let reason { entries.append(.info(reason)) }
    if let lastPortalLine { entries.append(.info(lastPortalLine)) }
    entries.append(.separator)
    let remembered = rememberedPortals
    if remembered.isEmpty {
      entries.append(.info("This network: nothing remembered"))
    } else {
      for host in remembered {
        let recipes = recipeCount(host: host)
        let suffix = recipes == 0 ? "" : " · \(recipes) recipe\(recipes == 1 ? "" : "s")"
        entries.append(.info("This network: \(host)\(suffix)"))
      }
    }
    entries.append(.action("Forget This Network", .forgetNetwork, !remembered.isEmpty))
    entries.append(.separator)
    entries.append(.action("Location: \(locationAllowed ? "allowed" : "not allowed")", .openLocationSettings, true))
    entries.append(.action("Accessibility: \(accessibilityAllowed ? "allowed" : "not allowed")", .openAccessibilitySettings, true))
    entries.append(.info("Local model: \(modelSet ? "set" : "not set") · Inbox: \(inboxSet ? "set" : "not set")"))
    entries.append(.separator)
    entries.append(.action("Check Now", .checkNow, true))
    if health == .paused {
      entries.append(.action("Resume", .resume, true))
    } else {
      entries.append(.submenu("Pause", [
        .action("For 1 Hour", .pauseHour, true),
        .action("Until I Join Another Network", .pauseNetwork, !networkKeys.isEmpty),
      ]))
    }
    entries.append(.separator)
    entries.append(.action("Open Log", .openLog, FileManager.default.fileExists(atPath: logFile.path)))
    entries.append(.action("Open Captures", .openCaptures, FileManager.default.fileExists(atPath: capturesDir.path)))
    entries.append(.action("Open Last Portal in Browser", .openPortal, !readText(lastPortalFile).isEmpty))
    entries.append(.separator)
    entries.append(.action("Quit Menu Bar Icon", .quit, true))
    return entries
  }
}

func runProcess(_ path: String, _ arguments: [String]) {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: path)
  process.arguments = arguments
  process.standardOutput = FileHandle.nullDevice
  process.standardError = FileHandle.nullDevice
  guard (try? process.run()) != nil else { return }
  process.waitUntilExit()
}

final class ActionItem: NSMenuItem {
  var menuAction: MenuAction = .quit
}

final class MenuBarController: NSObject, NSApplicationDelegate, NSMenuDelegate, CLLocationManagerDelegate {
  private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let menu = NSMenu()
  private let locationManager = CLLocationManager()
  private var locationAllowed = false
  private var timer: Timer?

  func applicationDidFinishLaunching(_ notification: Notification) {
    locationManager.delegate = self
    locationAllowed = locationManager.authorizationStatus == .authorizedAlways
    menu.delegate = self
    menu.autoenablesItems = false
    statusItem.menu = menu
    refreshIcon()
    timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refreshIcon() }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    openClickTarget()
    return false
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    locationAllowed = manager.authorizationStatus == .authorizedAlways
  }

  private func refreshIcon() {
    let snapshot = Snapshot(
      status: keyValues(readText(statusFile)), statusAge: modificationAge(statusFile), lastSuccess: [:],
      networks: "", recipeFiles: [], config: [:], inboxTokenInKeychain: false,
      accessibilityAllowed: true, locationAllowed: true
    )
    let health = snapshot.health
    let image = health.symbols.lazy.compactMap { NSImage(systemSymbolName: $0, accessibilityDescription: snapshot.headline) }.first
    image?.isTemplate = true
    statusItem.button?.image = image
    statusItem.button?.toolTip = snapshot.headline
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()
    for entry in Snapshot.load(locationAllowed: locationAllowed).entries { menu.addItem(item(for: entry)) }
  }

  private func item(for entry: Entry) -> NSMenuItem {
    switch entry {
    case .info(let text):
      let item = NSMenuItem(title: text, action: nil, keyEquivalent: "")
      item.isEnabled = false
      return item
    case .action(let title, let action, let enabled):
      let item = ActionItem(title: title, action: #selector(choose(_:)), keyEquivalent: "")
      item.target = self
      item.menuAction = action
      item.isEnabled = enabled
      return item
    case .submenu(let title, let entries):
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      let submenu = NSMenu(title: title)
      submenu.autoenablesItems = false
      for child in entries { submenu.addItem(self.item(for: child)) }
      item.submenu = submenu
      return item
    case .separator:
      return .separator()
    }
  }

  @objc private func choose(_ sender: ActionItem) {
    switch sender.menuAction {
    case .checkNow: runProcess("/bin/launchctl", ["kickstart", "gui/\(getuid())/\(agentLabel)"])
    case .pauseHour: runProcess(launcherCommand.path, ["pause", "3600"])
    case .pauseNetwork: runProcess(launcherCommand.path, ["pause", "next-network"])
    case .resume:
      runProcess(launcherCommand.path, ["resume"])
      runProcess("/bin/launchctl", ["kickstart", "gui/\(getuid())/\(agentLabel)"])
    case .forgetNetwork: runProcess(launcherCommand.path, ["forget-network"])
    case .openLog: NSWorkspace.shared.open(logFile)
    case .openCaptures: NSWorkspace.shared.open(capturesDir)
    case .openPortal:
      if let url = URL(string: readText(lastPortalFile).trimmingCharacters(in: .whitespacesAndNewlines)) {
        NSWorkspace.shared.open(url)
      }
    case .openLocationSettings: NSWorkspace.shared.open(URL(string: locationSettingsURL)!)
    case .openAccessibilitySettings: NSWorkspace.shared.open(URL(string: accessibilitySettingsURL)!)
    case .quit: NSApp.terminate(nil)
    }
    refreshIcon()
  }
}

func holdMenuBarLock() -> Bool {
  try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
  let descriptor = open(dataDir.appendingPathComponent("menu-bar.lock").path, O_CREAT | O_RDWR, 0o600)
  return descriptor >= 0 && flock(descriptor, LOCK_EX | LOCK_NB) == 0
}

func runMenuBar() {
  guard holdMenuBarLock() else { exit(0) }
  let app = NSApplication.shared
  let controller = MenuBarController()
  app.delegate = controller
  app.setActivationPolicy(.accessory)
  withExtendedLifetime(controller) { app.run() }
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
case "--menu-bar":
  runMenuBar()
case "--menu-text":
  let location = LocationPermission()
  print(Snapshot.load(locationAllowed: location.isAuthorized).entries.flatMap(\.textLines).joined(separator: "\n"))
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
