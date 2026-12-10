import Cocoa
import ApplicationServices
import CoreGraphics
import Foundation

// swann-ax: Native macOS Accessibility (AXUIElement) + CoreGraphics engine for Swann Browser.
// - Visible-row-only traversal for AXTable/AXOutline (never wastes time or misclicks off-screen rows)
// - Window-bounds clipping on every click target (prevents clicking wrong windows or clipped areas)
// - Fast native CGEvent input (click-pt, drag, scroll, key, paste, fill, quick-jump, kakaotalk-open)

func outJSON(_ obj: Any) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    } else {
        print("{\"ok\":false,\"error\":\"json_encode_failed\"}")
    }
    exit(0)
}

func failJSON(_ msg: String) -> Never {
    outJSON(["ok": false, "error": msg])
}

func normNFC(_ s: String) -> String {
    return s.precomposedStringWithCanonicalMapping
}

func normMatch(_ s: String) -> String {
    let nfc = normNFC(s).lowercased()
    return String(nfc.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) })
}

func titleMatches(_ title: String, _ query: String) -> Bool {
    let t = normNFC(title).lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    let q = normNFC(query).lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    if t.isEmpty || q.isEmpty { return false }
    if t.contains(q) { return true }
    let tn = normMatch(t), qn = normMatch(q)
    return !qn.isEmpty && !tn.isEmpty && tn.contains(qn)
}

// MARK: - AX Helpers

func axCopyAttr(_ el: AXUIElement, _ attr: String) -> AnyObject? {
    var val: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &val)
    guard err == .success, let v = val else { return nil }
    return v
}

func axString(_ el: AXUIElement, _ attr: String) -> String {
    guard let v = axCopyAttr(el, attr) else { return "" }
    if let s = v as? String { return normNFC(s) }
    if let num = v as? NSNumber { return num.stringValue }
    return ""
}

func axBool(_ el: AXUIElement, _ attr: String) -> Bool {
    guard let v = axCopyAttr(el, attr) as? NSNumber else { return false }
    return v.boolValue
}

func axPoint(_ el: AXUIElement) -> CGPoint? {
    guard let v = axCopyAttr(el, kAXPositionAttribute as String),
          CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var pt = CGPoint.zero
    if AXValueGetValue(v as! AXValue, .cgPoint, &pt) { return pt }
    return nil
}

func axSize(_ el: AXUIElement) -> CGSize? {
    guard let v = axCopyAttr(el, kAXSizeAttribute as String),
          CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var sz = CGSize.zero
    if AXValueGetValue(v as! AXValue, .cgSize, &sz) { return sz }
    return nil
}

func axFrame(_ el: AXUIElement) -> CGRect? {
    guard let p = axPoint(el), let s = axSize(el), s.width > 0, s.height > 0 else { return nil }
    return CGRect(origin: p, size: s)
}

/// Returns visible children only for AXTable/AXOutline so 10,000 off-screen rows are never walked or clicked!
func axVisibleChildren(_ el: AXUIElement, role: String? = nil) -> [AXUIElement] {
    let r = role ?? axRole(el)
    if r == "AXTable" || r == "AXOutline" {
        if let vis = axCopyAttr(el, kAXVisibleRowsAttribute as String) as? [AXUIElement], !vis.isEmpty {
            return vis
        }
        if let rows = axCopyAttr(el, kAXRowsAttribute as String) as? [AXUIElement], !rows.isEmpty {
            return Array(rows.prefix(25))
        }
    }
    guard let arr = axCopyAttr(el, kAXChildrenAttribute as String) as? [AXUIElement] else { return [] }
    return arr
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    guard let arr = axCopyAttr(el, kAXChildrenAttribute as String) as? [AXUIElement] else { return [] }
    return arr
}

func axWindows(_ app: AXUIElement) -> [AXUIElement] {
    guard let arr = axCopyAttr(app, kAXWindowsAttribute as String) as? [AXUIElement] else { return [] }
    return arr
}

func axRole(_ el: AXUIElement) -> String { axString(el, kAXRoleAttribute as String) }
func axTitle(_ el: AXUIElement) -> String { axString(el, kAXTitleAttribute as String) }
func axDesc(_ el: AXUIElement) -> String { axString(el, kAXDescriptionAttribute as String) }
func axValueStr(_ el: AXUIElement) -> String {
    guard let v = axCopyAttr(el, kAXValueAttribute as String) else { return "" }
    if let s = v as? String { return normNFC(s) }
    return ""
}
func axPlaceholder(_ el: AXUIElement) -> String { axString(el, kAXPlaceholderValueAttribute as String) }

func pointInside(_ pt: CGPoint, _ rect: CGRect?, inset: CGFloat = 2) -> Bool {
    guard let r = rect else { return true }
    let inner = r.insetBy(dx: min(inset, r.width / 4), dy: min(inset, r.height / 4))
    return inner.contains(pt)
}

func findTargetWindow(_ app: AXUIElement, wantTitle: String?, wantX: Double?, wantY: Double?) -> AXUIElement? {
    let wins = axWindows(app)
    guard !wins.isEmpty else { return nil }
    if let wt = wantTitle, !wt.isEmpty {
        if let exact = wins.first(where: { normNFC(axTitle($0)).trimmingCharacters(in: .whitespacesAndNewlines) == normNFC(wt).trimmingCharacters(in: .whitespacesAndNewlines) }) {
            return exact
        }
        if let fuzzy = wins.first(where: { titleMatches(axTitle($0), wt) }) {
            return fuzzy
        }
    }
    if let wx = wantX, let wy = wantY {
        if let byPos = wins.first(where: {
            guard let p = axPoint($0) else { return false }
            return abs(Double(p.x) - wx) < 30 && abs(Double(p.y) - wy) < 30
        }) {
            return byPos
        }
    }
    return wins.first
}

func activateApp(pid: pid_t) {
    let appEl = AXUIElementCreateApplication(pid)
    AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    if let app = NSRunningApplication(processIdentifier: pid) {
        app.activate(options: [.activateAllWindows])
    }
}

func activateBundle(_ bundleId: String) {
    guard !bundleId.isEmpty else { return }
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    if let a = apps.first {
        let appEl = AXUIElementCreateApplication(a.processIdentifier)
        AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        a.activate(options: [.activateAllWindows])
    }
}

func raiseWindow(_ win: AXUIElement, clickTitlebar: Bool = false) {
    AXUIElementPerformAction(win, kAXRaiseAction as CFString)
    AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(win, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    if clickTitlebar, let f = axFrame(win), f.width > 120, f.height > 80 {
        // Clicking the safe empty middle of the titlebar makes this exact window key without triggering traffic lights or buttons
        let pt = CGPoint(x: round(f.minX + f.width * 0.52), y: round(f.minY + 14))
        postClick(pt: pt, clicks: 1)
        usleep(70_000)
    }
}

// MARK: - CGEvent Input Helpers

func parseModFlags(_ csv: String?) -> CGEventFlags {
    var flags: CGEventFlags = []
    for m in (csv ?? "").split(separator: ",").map({ $0.trimmingCharacters(in: .whitespaces).lowercased() }) {
        if m == "command" { flags.insert(.maskCommand) }
        else if m == "shift" { flags.insert(.maskShift) }
        else if m == "option" { flags.insert(.maskAlternate) }
        else if m == "control" { flags.insert(.maskControl) }
    }
    return flags
}

func postKey(code: CGKeyCode, flags: CGEventFlags = []) {
    let src = CGEventSource(stateID: .hidSystemState)
    if let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true),
       let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false) {
        if !flags.isEmpty {
            down.flags = flags
            up.flags = flags
        }
        down.post(tap: .cghidEventTap)
        usleep(22_000)
        up.post(tap: .cghidEventTap)
    }
}

func postClick(pt: CGPoint, clicks: Int = 1, right: Bool = false) {
    let src = CGEventSource(stateID: .hidSystemState)
    let btn: CGMouseButton = right ? .right : .left
    let downType: CGEventType = right ? .rightMouseDown : .leftMouseDown
    let upType: CGEventType = right ? .rightMouseUp : .leftMouseUp
    if let mv = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
        mv.post(tap: .cghidEventTap)
        usleep(18_000)
    }
    for n in 1...max(1, clicks) {
        if let dn = CGEvent(mouseEventSource: src, mouseType: downType, mouseCursorPosition: pt, mouseButton: btn),
           let up = CGEvent(mouseEventSource: src, mouseType: upType, mouseCursorPosition: pt, mouseButton: btn) {
            dn.setIntegerValueField(.mouseEventClickState, value: Int64(n))
            up.setIntegerValueField(.mouseEventClickState, value: Int64(n))
            dn.post(tap: .cghidEventTap)
            usleep(28_000)
            up.post(tap: .cghidEventTap)
            usleep(28_000)
        }
    }
}

func postDrag(p1: CGPoint, p2: CGPoint, steps: Int, holdMs: Int, flags: CGEventFlags) {
    let src = CGEventSource(stateID: .hidSystemState)
    let post = { (t: CGEventType, p: CGPoint, state: Int64) in
        if let e = CGEvent(mouseEventSource: src, mouseType: t, mouseCursorPosition: p, mouseButton: .left) {
            e.setIntegerValueField(.mouseEventClickState, value: state)
            if !flags.isEmpty { e.flags = flags }
            e.post(tap: .cghidEventTap)
        }
    }
    post(.mouseMoved, p1, 0)
    usleep(25_000)
    post(.leftMouseDown, p1, 1)
    usleep(useconds_t(max(0, holdMs) * 1000))
    let n = max(2, min(40, steps))
    for i in 1...n {
        let ratio = CGFloat(i) / CGFloat(n)
        let pt = CGPoint(x: p1.x + (p2.x - p1.x) * ratio, y: p1.y + (p2.y - p1.y) * ratio)
        post(.leftMouseDragged, pt, 1)
        usleep(15_000)
    }
    post(.leftMouseUp, p2, 1)
}

func postScroll(dx: Int32, dy: Int32, at pt: CGPoint?) {
    let src = CGEventSource(stateID: .hidSystemState)
    if let p = pt, let mv = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) {
        mv.post(tap: .cghidEventTap)
        usleep(20_000)
    }
    if let s = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
        s.post(tap: .cghidEventTap)
    }
}

func withPreservedPasteboard<T>(_ text: String, _ body: () -> T) -> T {
    let pb = NSPasteboard.general
    let prev = pb.string(forType: .string)
    pb.clearContents()
    pb.setString(text, forType: .string)
    defer {
        pb.clearContents()
        if let prev = prev, !prev.isEmpty {
            pb.setString(prev, forType: .string)
        }
    }
    return body()
}

// MARK: - CLI Arg Parser

struct Args {
    let cmd: String
    var positional: [String] = []
    var flags: [String: String] = [:]
    var bools: Set<String> = []

    init(_ raw: [String]) {
        self.cmd = raw.count > 1 ? raw[1] : ""
        var i = 2
        while i < raw.count {
            let a = raw[i]
            if a.hasPrefix("--") {
                let key = String(a.dropFirst(2))
                if ["double", "right", "clear", "submit", "fallback-bottom", "include-menubar", "confirm-enter"].contains(key) {
                    bools.insert(key)
                    i += 1
                } else if i + 1 < raw.count {
                    flags[key] = raw[i + 1]
                    i += 2
                } else {
                    i += 1
                }
            } else {
                positional.append(a)
                i += 1
            }
        }
    }

    func int(_ idx: Int) -> Int32? { idx < positional.count ? Int32(positional[idx]) : nil }
    func dbl(_ idx: Int) -> Double? { idx < positional.count ? Double(positional[idx]) : nil }
    func flagDouble(_ k: String) -> Double? { flags[k].flatMap { Double($0) } }
    func flagInt(_ k: String) -> Int? { flags[k].flatMap { Int($0) } }
}

func readStdinString() -> String {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    return String(data: data, encoding: .utf8) ?? ""
}

// MARK: - Subcommands

func cmdWindows(_ a: Args) {
    let needlesRaw = a.flags["needles"] ?? ""
    var needles: [String] = []
    if let d = needlesRaw.data(using: .utf8),
       let arr = try? JSONSerialization.jsonObject(with: d) as? [String] {
        needles = arr.map { normNFC($0).lowercased() }.filter { !$0.isEmpty }
    }
    let filterByApp = !needles.isEmpty
    var matchedPids: [pid_t: String] = [:]
    for app in NSWorkspace.shared.runningApplications {
        let pid = app.processIdentifier
        if !filterByApp {
            if app.activationPolicy == .regular {
                matchedPids[pid] = normNFC(app.localizedName ?? "")
            }
            continue
        }
        let lname = normNFC(app.localizedName ?? "").lowercased()
        let bid = (app.bundleIdentifier ?? "").lowercased()
        let burl = normNFC(app.bundleURL?.path ?? "").lowercased()
        let hay = "\(lname) \(bid) \(burl)"
        if needles.contains(where: { hay.contains($0) }) {
            matchedPids[pid] = normNFC(app.localizedName ?? "")
        }
    }

    let opts: CGWindowListOption = [.optionAll, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else {
        outJSON(["ok": true, "windows": []])
    }
    var out: [[String: Any]] = []
    for w in list {
        let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
        if layer != 0 { continue }
        let pid = pid_t((w[kCGWindowOwnerPID as String] as? Int) ?? 0)
        let owner = normNFC((w[kCGWindowOwnerName as String] as? String) ?? "")
        if owner.contains("Open and Save Panel") { continue }
        if filterByApp {
            if matchedPids[pid] == nil && !needles.contains(where: { owner.lowercased().contains($0) }) { continue }
        } else {
            if matchedPids[pid] == nil { continue }
        }
        guard let b = w[kCGWindowBounds as String] as? [String: Any] else { continue }
        let width = Int((b["Width"] as? Double) ?? 0)
        let height = Int((b["Height"] as? Double) ?? 0)
        if width < 120 || height < 120 { continue }
        out.append([
            "pid": Int(pid),
            "wid": (w[kCGWindowNumber as String] as? Int) ?? 0,
            "owner": owner,
            "title": normNFC((w[kCGWindowName as String] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            "onScreen": ((w[kCGWindowIsOnscreen as String] as? Int) ?? 0) != 0,
            "x": Int((b["X"] as? Double) ?? 0),
            "y": Int((b["Y"] as? Double) ?? 0),
            "width": width,
            "height": height,
        ])
    }
    outJSON(["ok": true, "windows": out])
}

func cmdAxTree(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let winFilter = a.flags["window"].map { normNFC($0).lowercased() } ?? ""
    let filterStr = a.flags["filter"].map { normNFC($0).lowercased() } ?? ""
    let maxDepth = min(10, max(1, a.flagInt("depth") ?? 6))
    let maxItems = min(250, max(10, a.flagInt("max") ?? 120))

    let appEl = AXUIElementCreateApplication(pid)
    let appName = NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
    let wins = axWindows(appEl)
    var winList: [[String: Any]] = []
    var items: [[String: Any]] = []
    var visited = 0

    func walk(_ el: AXUIElement, depth: Int, winTitle: String, clipRect: CGRect?) {
        if items.count >= maxItems || depth > maxDepth || visited > 1200 { return }
        visited += 1
        let role = axRole(el)
        let title = axTitle(el)
        let desc = axDesc(el)
        let val = String(axValueStr(el).prefix(60))
        let ph = axPlaceholder(el)
        let label = !title.isEmpty ? title : (!desc.isEmpty ? desc : (!val.isEmpty ? val : ph))
        let hay = "\(role) \(label) \(val) \(winTitle)".lowercased()
        let match = filterStr.isEmpty || hay.contains(filterStr)
        let frame = axFrame(el)
        let nextClip: CGRect? = (role == "AXScrollArea" && frame != nil)
            ? (clipRect != nil ? clipRect!.intersection(frame!) : frame!)
            : clipRect

        if match, let f = frame, f.width > 2, f.height > 2 {
            let center = CGPoint(x: round(f.midX), y: round(f.midY))
            if pointInside(center, clipRect, inset: 1) {
                let interactive = role.contains("Button") || role.contains("TextField") || role.contains("TextArea")
                    || role.contains("SearchField") || role.contains("CheckBox") || role.contains("RadioButton")
                    || role.contains("PopUpButton") || role.contains("MenuItem") || role.contains("Cell")
                    || role.contains("Row") || role.contains("Tab") || role.contains("Slider") || role.contains("Link")
                if !label.isEmpty || interactive {
                    var obj: [String: Any] = [
                        "role": role,
                        "label": String(label.prefix(80)),
                        "ptX": Int(center.x),
                        "ptY": Int(center.y),
                        "w": Int(round(f.width)),
                        "h": Int(round(f.height)),
                    ]
                    if !winTitle.isEmpty { obj["win"] = winTitle }
                    if !val.isEmpty && val != label { obj["value"] = val }
                    items.append(obj)
                }
            }
        }
        for c in axVisibleChildren(el, role: role) {
            if items.count >= maxItems || visited > 1200 { break }
            walk(c, depth: depth + 1, winTitle: winTitle, clipRect: nextClip)
        }
    }

    for (idx, w) in wins.enumerated() {
        let wt = axTitle(w).trimmingCharacters(in: .whitespacesAndNewlines)
        let wf = axFrame(w)
        winList.append(["index": idx, "title": wt.isEmpty ? "(제목 없음)" : wt, "x": Int(wf?.minX ?? 0), "y": Int(wf?.minY ?? 0), "w": Int(wf?.width ?? 0), "h": Int(wf?.height ?? 0)])
        if !winFilter.isEmpty && !titleMatches(wt, winFilter) { continue }
        walk(w, depth: 0, winTitle: wt, clipRect: wf)
    }
    outJSON(["ok": true, "app": normNFC(appName), "windows": winList, "items": items])
}

func modSymbols(_ mods: Int) -> String {
    var out = ""
    if (mods & 4) != 0 { out += "⌃" }
    if (mods & 2) != 0 { out += "⌥" }
    if (mods & 1) != 0 { out += "⇧" }
    if (mods & 8) == 0 { out += "⌘" }
    return out
}

func cmdMenuList(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let appEl = AXUIElementCreateApplication(pid)
    let appName = NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
    guard let bar = axCopyAttr(appEl, kAXMenuBarAttribute as String) else {
        failJSON("메뉴바를 읽지 못했어요.")
    }
    let barEl = bar as! AXUIElement
    let barItems = axChildren(barEl)
    var lines: [String] = []
    for (idx, bi) in barItems.enumerated() {
        if idx == 0 { continue }
        let bName = axTitle(bi).trimmingCharacters(in: .whitespacesAndNewlines)
        if bName.isEmpty { continue }
        guard let menu = axChildren(bi).first else { continue }
        var entries: [String] = []
        for it in axChildren(menu) {
            if entries.count >= 24 { break }
            let name = axTitle(it).trimmingCharacters(in: .whitespacesAndNewlines)
            if name.isEmpty { continue }
            if !axBool(it, kAXEnabledAttribute as String) { continue }
            let cmdChar = axString(it, "AXMenuItemCmdChar")
            let cmdMods = (axCopyAttr(it, "AXMenuItemCmdModifiers") as? NSNumber)?.intValue ?? 0
            let sc = cmdChar.isEmpty ? "" : " (\(modSymbols(cmdMods))\(cmdChar))"
            entries.append("\(name)\(sc)")
        }
        if !entries.isEmpty {
            lines.append("[\(bName)] \(entries.joined(separator: " · "))")
        }
    }
    outJSON(["ok": true, "app": normNFC(appName), "menus": lines.joined(separator: "\n")])
}

func cmdMenuClick(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let rawPath = a.flags["path"] ?? "[]"
    var wantPath: [String] = []
    if let d = rawPath.data(using: .utf8),
       let arr = try? JSONSerialization.jsonObject(with: d) as? [String] {
        wantPath = arr.map { normMatch($0) }.filter { !$0.isEmpty }
    }
    let wantItem = normMatch(a.flags["item"] ?? "")
    if wantPath.isEmpty && wantItem.isEmpty { failJSON("menuPath 또는 item이 필요해요.") }

    let appEl = AXUIElementCreateApplication(pid)
    guard let bar = axCopyAttr(appEl, kAXMenuBarAttribute as String) else {
        failJSON("메뉴바를 읽지 못했어요.")
    }
    let barItems = axChildren(bar as! AXUIElement)
    var executed: String? = nil

    func searchMenu(_ menu: AXUIElement, depth: Int, acc: [String]) {
        if executed != nil || depth > 3 { return }
        for it in axChildren(menu) {
            if executed != nil { return }
            let name = axTitle(it).trimmingCharacters(in: .whitespacesAndNewlines)
            if name.isEmpty || !axBool(it, kAXEnabledAttribute as String) { continue }
            let n = normMatch(name)
            let curAcc = acc + [name]
            if !wantPath.isEmpty {
                let targetIdx = depth + 1
                if targetIdx == wantPath.count - 1 && n.contains(wantPath[targetIdx]) {
                    if AXUIElementPerformAction(it, kAXPressAction as CFString) == .success {
                        executed = curAcc.joined(separator: " > ")
                        return
                    }
                } else if targetIdx < wantPath.count - 1 && n.contains(wantPath[targetIdx]) {
                    if let sub = axChildren(it).first {
                        searchMenu(sub, depth: depth + 1, acc: curAcc)
                    }
                }
            } else if !wantItem.isEmpty && n.contains(wantItem) {
                if AXUIElementPerformAction(it, kAXPressAction as CFString) == .success {
                    executed = curAcc.joined(separator: " > ")
                    return
                }
            }
        }
    }

    for (idx, bi) in barItems.enumerated() {
        if idx == 0 || executed != nil { continue }
        let bName = axTitle(bi).trimmingCharacters(in: .whitespacesAndNewlines)
        if wantPath.count > 1 && !normMatch(bName).contains(wantPath[0]) { continue }
        if let menu = axChildren(bi).first {
            searchMenu(menu, depth: 0, acc: [bName])
        }
    }
    if let ex = executed {
        outJSON(["ok": true, "executed": ex])
    } else {
        failJSON("일치하는 활성화 메뉴 항목을 찾지 못했어요.")
    }
}

func cmdReadText(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let appEl = AXUIElementCreateApplication(pid)
    guard let rw = findTargetWindow(appEl, wantTitle: a.flags["window"], wantX: a.flagDouble("x"), wantY: a.flagDouble("y")) else {
        failJSON("대상 창을 찾지 못했어요.")
    }
    var out: [String] = []
    var seen = Set<String>()
    var visited = 0

    func pushText(_ raw: String) {
        let txt = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        if !txt.isEmpty && txt.count <= 320 && !seen.contains(txt) {
            seen.insert(txt)
            out.append(txt)
        }
    }

    func walk(_ el: AXUIElement, depth: Int) {
        if visited > 1800 || out.count >= 100 || depth > 15 { return }
        visited += 1
        let role = axRole(el)
        if role.contains("StaticText") || role.contains("TextArea") || role.contains("TextField") || role.contains("Heading") || role.contains("Link") {
            let v = axValueStr(el).trimmingCharacters(in: .whitespacesAndNewlines)
            let t = axTitle(el).trimmingCharacters(in: .whitespacesAndNewlines)
            let d = axDesc(el).trimmingCharacters(in: .whitespacesAndNewlines)
            pushText(!v.isEmpty ? v : (!t.isEmpty ? t : d))
        } else if role == "AXCell" || role == "AXRow" || role == "AXGroup" || role == "AXButton" {
            let d = axDesc(el).trimmingCharacters(in: .whitespacesAndNewlines)
            if d.count >= 4 { pushText(d) }
        }
        for c in axVisibleChildren(el, role: role) {
            if out.count >= 100 || visited > 1800 { break }
            walk(c, depth: depth + 1)
        }
    }
    walk(rw, depth: 0)
    outJSON(["ok": true, "windowTitle": axTitle(rw), "texts": out])
}

/// Extracts macOS Messages.app LEFT sidebar recent conversation rows separately from the right open chat pane,
/// so an old currently-selected conversation is NEVER mistaken for the latest incoming message.
func cmdMessagesSidebar(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let appEl = AXUIElementCreateApplication(pid)
    guard let rw = findTargetWindow(appEl, wantTitle: a.flags["window"], wantX: a.flagDouble("x"), wantY: a.flagDouble("y")) else {
        failJSON("Messages 창을 찾지 못했어요.")
    }
    guard let winFrame = axFrame(rw) else { failJSON("Messages 창 크기를 읽지 못했어요.") }
    let splitX = winFrame.minX + winFrame.width * 0.44

    struct SideRow {
        let y: CGFloat
        let x: CGFloat
        let h: CGFloat
        let w: CGFloat
        let pinned: Bool
        let text: String
        let lines: [String]
    }
    var sidebarRows: [SideRow] = []
    var seenSideText = Set<String>()
    var openChatTexts: [String] = []
    var seenChat = Set<String>()
    var visited = 0

    func gatherLeafTexts(_ el: AXUIElement, depth: Int, acc: inout [String], seen: inout Set<String>) {
        if depth > 6 || acc.count >= 8 { return }
        let role = axRole(el)
        let v = axValueStr(el).trimmingCharacters(in: .whitespacesAndNewlines)
        let t = axTitle(el).trimmingCharacters(in: .whitespacesAndNewlines)
        let d = axDesc(el).trimmingCharacters(in: .whitespacesAndNewlines)
        for cand in [v, t, d] {
            let clean = cand.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            if !clean.isEmpty && clean.count <= 260 && !seen.contains(clean) {
                seen.insert(clean)
                acc.append(clean)
            }
        }
        if role == "AXStaticText" { return }
        for c in axVisibleChildren(el, role: role) {
            if acc.count >= 8 { break }
            gatherLeafTexts(c, depth: depth + 1, acc: &acc, seen: &seen)
        }
    }

    func walk(_ el: AXUIElement, depth: Int) {
        if visited > 3000 || depth > 18 { return }
        visited += 1
        let role = axRole(el)
        let f = axFrame(el)

        if let f = f {
            let inWindow = f.midY >= winFrame.minY + 32 && f.midY <= winFrame.maxY && f.midX >= winFrame.minX && f.midX <= winFrame.maxX
            if inWindow && f.midX < splitX {
                let isRowCandidate = (role == "AXCell" || role == "AXRow" || role == "AXGroup" || role == "AXButton")
                    && f.height >= 34 && f.height <= 190 && f.width >= 55 && f.width <= winFrame.width * 0.45
                if isRowCandidate {
                    var lines: [String] = []
                    var localSeen = Set<String>()
                    gatherLeafTexts(el, depth: 0, acc: &lines, seen: &localSeen)
                    let joined = lines.joined(separator: " | ")
                    if joined.count >= 2 && !seenSideText.contains(joined) {
                        let isPinned = f.width < (winFrame.width * 0.20) && f.minY < (winFrame.minY + 230)
                        // Skip toolbar buttons / search bar labels
                        if !["검색", "Search", "새 메시지", "Compose", "필터", "Filter"].contains(joined) {
                            seenSideText.insert(joined)
                            sidebarRows.append(SideRow(y: f.midY, x: f.midX, h: f.height, w: f.width, pinned: isPinned, text: joined, lines: lines))
                            if role == "AXCell" || role == "AXRow" { return }
                        }
                    }
                }
            } else if inWindow && f.midX >= splitX {
                if openChatTexts.count < 40 && (role.contains("StaticText") || role.contains("TextArea") || role == "AXGroup") {
                    let v = axValueStr(el).trimmingCharacters(in: .whitespacesAndNewlines)
                    let t = axTitle(el).trimmingCharacters(in: .whitespacesAndNewlines)
                    let d = axDesc(el).trimmingCharacters(in: .whitespacesAndNewlines)
                    let txt = (!v.isEmpty ? v : (!t.isEmpty ? t : d)).replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
                    if !txt.isEmpty && txt.count <= 320 && !seenChat.contains(txt) {
                        seenChat.insert(txt)
                        openChatTexts.append(txt)
                    }
                }
            }
        }

        for c in axVisibleChildren(el, role: role) {
            if visited > 3000 { break }
            walk(c, depth: depth + 1)
        }
    }
    walk(rw, depth: 0)

    // Deduplicate overlapping nested groups at the same vertical slot (keep richest text per ~28px band)
    let sorted = sidebarRows.sorted { $0.y < $1.y }
    var deduped: [SideRow] = []
    for row in sorted {
        if let last = deduped.last, !row.pinned && !last.pinned && abs(row.y - last.y) < 26 {
            if row.text.count > last.text.count {
                deduped[deduped.count - 1] = row
            }
        } else {
            deduped.append(row)
        }
    }

    let items: [[String: Any]] = deduped.prefix(20).map { r in
        [
            "x": Int(r.x),
            "y": Int(r.y),
            "pinned": r.pinned,
            "text": r.text,
            "lines": r.lines,
        ]
    }
    outJSON([
        "ok": true,
        "windowTitle": axTitle(rw),
        "sidebarItems": items,
        "openChatTexts": Array(openChatTexts.suffix(15)),
    ])
}

func cmdFocusWindow(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    activateApp(pid: pid)
    usleep(130_000)
    let appEl = AXUIElementCreateApplication(pid)
    if let rw = findTargetWindow(appEl, wantTitle: a.flags["window"], wantX: a.flagDouble("x"), wantY: a.flagDouble("y")) {
        raiseWindow(rw, clickTitlebar: true)
        outJSON(["ok": true, "windowTitle": axTitle(rw)])
    }
    outJSON(["ok": true, "windowTitle": a.flags["window"] ?? ""])
}

func cmdClickElement(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let wantLabel = normNFC(a.flags["label"] ?? "").lowercased()
    let wantNorm = normMatch(wantLabel)
    let wantRole = (a.flags["role"] ?? "").lowercased()
    let isDouble = a.bools.contains("double")
    let restoreBundle = a.flags["restore-bundle"] ?? ""

    let appEl = AXUIElementCreateApplication(pid)
    guard let rw = findTargetWindow(appEl, wantTitle: a.flags["window"], wantX: a.flagDouble("x"), wantY: a.flagDouble("y")) else {
        failJSON("대상 창을 찾지 못했어요.")
    }
    let winFrame = axFrame(rw)

    var bestScore = -1
    var bestEl: AXUIElement? = nil
    var bestPt = CGPoint.zero
    var bestRole = ""
    var bestLbl = ""
    var visited = 0

    func walk(_ el: AXUIElement, depth: Int, clipRect: CGRect?) {
        if visited > 900 || depth > 9 { return }
        visited += 1
        let role = axRole(el)
        let frame = axFrame(el)
        let nextClip: CGRect? = (role == "AXScrollArea" && frame != nil)
            ? (clipRect != nil ? clipRect!.intersection(frame!) : frame!)
            : clipRect

        if let f = frame, f.width > 4, f.height > 4 {
            let center = CGPoint(x: round(f.midX), y: round(f.midY))
            if pointInside(center, clipRect, inset: 2) {
                let t = axTitle(el), d = axDesc(el), v = String(axValueStr(el).prefix(60))
                let lbl = (!t.isEmpty ? t : (!d.isEmpty ? d : v)).trimmingCharacters(in: .whitespacesAndNewlines)
                let low = lbl.lowercased()
                let nl = normMatch(lbl)
                let roleOk = wantRole.isEmpty || role.lowercased().contains(wantRole)
                let labelOk = wantLabel.isEmpty || low.contains(wantLabel) || (!wantNorm.isEmpty && nl.contains(wantNorm))
                if roleOk && labelOk && (!wantLabel.isEmpty || !wantRole.isEmpty) {
                    let exact = !wantLabel.isEmpty && (low == wantLabel || (!wantNorm.isEmpty && nl == wantNorm))
                    let interactiveBonus = (role.contains("Button") || role.contains("Tab") || role.contains("MenuItem") || role.contains("CheckBox") || role.contains("Link")) ? 15 : 0
                    let topBonus = winFrame != nil ? max(0, 20 - Int((center.y - winFrame!.minY) / 35)) : 0
                    let score = (exact ? 100 : 50) + interactiveBonus + topBonus - min(40, lbl.count)
                    if score > bestScore {
                        bestScore = score
                        bestEl = el
                        bestPt = center
                        bestRole = role
                        bestLbl = lbl
                    }
                }
            }
        }
        for c in axVisibleChildren(el, role: role) {
            if visited > 900 { break }
            walk(c, depth: depth + 1, clipRect: nextClip)
        }
    }
    walk(rw, depth: 0, clipRect: winFrame)

    guard let targetEl = bestEl else {
        failJSON("창에서 일치하는 보이는 요소를 찾지 못했어요: \(wantLabel.isEmpty ? wantRole : wantLabel)")
    }

    var via = ""
    let pressable = !isDouble && (bestRole.contains("Button") || bestRole.contains("CheckBox") || bestRole.contains("RadioButton") || bestRole.contains("MenuItem") || bestRole.contains("PopUpButton") || bestRole.contains("Tab"))
    if pressable && AXUIElementPerformAction(targetEl, kAXPressAction as CFString) == .success {
        via = "AXPress"
    } else {
        activateApp(pid: pid)
        usleep(130_000)
        raiseWindow(rw)
        usleep(70_000)
        postClick(pt: bestPt, clicks: isDouble ? 2 : 1)
        via = isDouble ? "HID-double" : "HID-click"
        if !restoreBundle.isEmpty {
            usleep(160_000)
            activateBundle(restoreBundle)
        }
    }
    outJSON(["ok": true, "via": via, "role": bestRole, "label": bestLbl, "x": Int(bestPt.x), "y": Int(bestPt.y)])
}

func cmdFill(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let text = readStdinString()
    if text.isEmpty { failJSON("입력할 텍스트가 비어 있어요.") }

    let wantLabel = normNFC(a.flags["label"] ?? "").lowercased()
    let wantRole = (a.flags["role"] ?? "").lowercased()
    let clearFirst = a.bools.contains("clear")
    let doSubmit = a.bools.contains("submit")
    let fallbackBottom = a.bools.contains("fallback-bottom")
    let restoreBundle = a.flags["restore-bundle"] ?? ""

    activateApp(pid: pid)
    usleep(140_000)

    let appEl = AXUIElementCreateApplication(pid)
    guard let rw = findTargetWindow(appEl, wantTitle: a.flags["window"], wantX: a.flagDouble("x"), wantY: a.flagDouble("y")) else {
        if !restoreBundle.isEmpty { activateBundle(restoreBundle) }
        failJSON("열려 있는 대상 창을 찾지 못했어요.")
    }
    raiseWindow(rw)
    usleep(100_000)
    let winFrame = axFrame(rw)

    var bestScore = -1
    var bestEl: AXUIElement? = nil
    var bestPt: CGPoint? = nil
    var bestRole = ""
    var visited = 0

    func findInput(_ el: AXUIElement, depth: Int) {
        if visited > 450 || depth > 9 { return }
        visited += 1
        let role = axRole(el)
        if role == "AXTable" || role == "AXOutline" || role == "AXList" {
            return
        }
        let isInput = role == "AXTextArea" || role == "AXTextField" || role == "AXSearchField" || role == "AXComboBox"
        if isInput && (wantRole.isEmpty || role.lowercased().contains(wantRole)) {
            if let f = axFrame(el), f.width >= 40, f.height >= 14 {
                let center = CGPoint(x: round(f.midX), y: round(f.midY))
                if pointInside(center, winFrame, inset: 2) {
                    let hay = "\(axTitle(el)) \(axDesc(el)) \(axPlaceholder(el))".lowercased()
                    if wantLabel.isEmpty || hay.contains(wantLabel) {
                        let bottomScore = min(80, Int(f.maxY / 15))
                        let score = (wantLabel.isEmpty ? 0 : 120) + (role == "AXTextArea" ? 40 : 10) + bottomScore
                        if score > bestScore {
                            bestScore = score
                            bestEl = el
                            bestPt = center
                            bestRole = role
                        }
                    }
                }
            }
        }
        for c in axChildren(el) {
            if visited > 450 { break }
            findInput(c, depth: depth + 1)
        }
    }
    findInput(rw, depth: 0)

    if bestPt == nil && fallbackBottom, let f = winFrame, f.width > 100, f.height > 100 {
        bestPt = CGPoint(x: round(f.minX + f.width * 0.45), y: round(f.maxY - 58))
    }

    let result: [String: Any] = withPreservedPasteboard(text) {
        if let pt = bestPt {
            postClick(pt: pt, clicks: 1)
        }
        if let el = bestEl {
            AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
        usleep(85_000)

        if clearFirst {
            postKey(code: 0, flags: .maskCommand)
            usleep(35_000)
            postKey(code: 51)
            usleep(35_000)
        }

        postKey(code: 9, flags: .maskCommand)
        usleep(140_000)

        var midVal = bestEl.map { axValueStr($0) } ?? ""
        if let el = bestEl, midVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, text as CFTypeRef)
            usleep(75_000)
            midVal = axValueStr(el)
        }

        if doSubmit {
            postKey(code: 36)
            usleep(220_000)
        }

        let afterVal = bestEl.map { axValueStr($0) } ?? ""
        return [
            "ok": true,
            "foundInput": bestEl != nil,
            "role": bestRole,
            "windowTitle": axTitle(rw),
            "typedOk": bestEl == nil || !midVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            "clearedAfterEnter": bestEl != nil && !midVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && afterVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            "midLen": midVal.count,
            "afterLen": afterVal.count,
        ]
    }

    if !restoreBundle.isEmpty {
        usleep(90_000)
        activateBundle(restoreBundle)
    }
    outJSON(result)
}

/// Universal 1-shot Quick Switcher (Cmd+K / Cmd+P / Cmd+F) for ANY macOS app (Slack, Discord, Telegram, Notion, Obsidian, VS Code, etc.)
func cmdQuickJump(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let query = readStdinString().trimmingCharacters(in: .whitespacesAndNewlines)
    if query.isEmpty { failJSON("이동할 대상 검색어가 비어 있어요.") }

    let keyCode = CGKeyCode(a.flagInt("key-code") ?? 40) // default 'k' (Cmd+K)
    let mods = parseModFlags(a.flags["mods"] ?? "command")
    let confirmEnter = a.bools.contains("confirm-enter")
    let restoreBundle = a.flags["restore-bundle"] ?? ""

    activateApp(pid: pid)
    usleep(140_000)
    let appEl = AXUIElementCreateApplication(pid)
    if let rw = findTargetWindow(appEl, wantTitle: a.flags["window"], wantX: a.flagDouble("x"), wantY: a.flagDouble("y")) {
        raiseWindow(rw, clickTitlebar: true)
    }

    withPreservedPasteboard(query) {
        postKey(code: keyCode, flags: mods)
        usleep(240_000)
        postKey(code: 0, flags: .maskCommand) // Cmd+A
        usleep(35_000)
        postKey(code: 51) // Delete
        usleep(35_000)
        postKey(code: 9, flags: .maskCommand) // Cmd+V
        usleep(380_000)
        if confirmEnter {
            postKey(code: 36) // Return
            usleep(300_000)
        }
    }

    if !restoreBundle.isEmpty {
        usleep(100_000)
        activateBundle(restoreBundle)
    }
    outJSON(["ok": true, "query": query, "confirmed": confirmEnter])
}

/// Extracts the primary title (topmost AXStaticText) and visible center of a row inside an AXTable.
func extractRowTitle(_ row: AXUIElement) -> (title: String, allTexts: [String]) {
    var texts: [(y: CGFloat, txt: String)] = []
    var visited = 0
    func walk(_ el: AXUIElement, depth: Int) {
        if visited > 45 || depth > 5 { return }
        visited += 1
        let r = axRole(el)
        if r == "AXStaticText" {
            let raw = (!axValueStr(el).isEmpty ? axValueStr(el) : (!axTitle(el).isEmpty ? axTitle(el) : axDesc(el)))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !raw.isEmpty {
                let y = axPoint(el)?.y ?? 99999
                texts.append((y: y, txt: raw))
            }
        }
        for c in axChildren(el) { walk(c, depth: depth + 1) }
    }
    walk(row, depth: 0)
    texts.sort { $0.y < $1.y }
    let list = texts.map { $0.txt }
    return (title: list.first ?? "", allTexts: list)
}

func cmdKakaoOpen(_ a: Args) {
    guard let pid = a.int(0) else { failJSON("pid required") }
    let targetName = readStdinString().trimmingCharacters(in: .whitespacesAndNewlines)
    if targetName.isEmpty { failJSON("검색할 채팅방 이름이 비어 있어요.") }

    activateApp(pid: pid)
    usleep(160_000)
    let appEl = AXUIElementCreateApplication(pid)
    let wins = axWindows(appEl)
    let mainWin = wins.first(where: {
        let t = normNFC(axTitle($0)).lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty || t == "카카오톡" || t == "kakaotalk"
    }) ?? wins.first
    guard let mw = mainWin else { failJSON("카카오톡 메인 창을 찾지 못했어요.") }

    // CRITICAL: Click safe middle of MAIN window's titlebar so Cmd+2 / Cmd+F NEVER land in an unrelated open chatroom!
    raiseWindow(mw, clickTitlebar: true)
    let mwFrame = axFrame(mw)

    let wantLow = normNFC(targetName).lowercased()
    let wantNorm = normMatch(targetName)

    let hitInfo: [String: Any] = withPreservedPasteboard(targetName) {
        // Cmd+2 (채팅 탭) -> Cmd+F (채팅방 검색)
        postKey(code: 19, flags: .maskCommand)
        usleep(150_000)
        postKey(code: 3, flags: .maskCommand)
        usleep(220_000)

        // Focus search field inside MAIN window (skipping AXTable!)
        var searchField: AXUIElement? = nil
        var v1 = 0
        func findField(_ el: AXUIElement, depth: Int) {
            if searchField != nil || v1 > 200 || depth > 6 { return }
            v1 += 1
            let r = axRole(el)
            if r == "AXTable" || r == "AXOutline" { return }
            if r == "AXSearchField" || r == "AXTextField" {
                if let f = axFrame(el), pointInside(CGPoint(x: f.midX, y: f.midY), mwFrame) {
                    searchField = el
                    return
                }
            }
            for c in axChildren(el) { findField(c, depth: depth + 1) }
        }
        findField(mw, depth: 0)
        if let sf = searchField {
            if let f = axFrame(sf) {
                postClick(pt: CGPoint(x: round(f.midX), y: round(f.midY)), clicks: 1)
            }
            AXUIElementSetAttributeValue(sf, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            usleep(60_000)
        }

        // Cmd+A -> Delete -> Cmd+V
        postKey(code: 0, flags: .maskCommand)
        usleep(35_000)
        postKey(code: 51)
        usleep(35_000)
        postKey(code: 9, flags: .maskCommand)
        usleep(480_000)

        // Locate visible rows inside MAIN window's AXTable(s) ONLY — never off-screen rows, never message previews beating room titles!
        var visibleRows: [AXUIElement] = []
        var vTable = 0
        func findTables(_ el: AXUIElement, depth: Int) {
            if vTable > 250 || depth > 7 { return }
            vTable += 1
            let r = axRole(el)
            if r == "AXTable" || r == "AXOutline" {
                let rows = axVisibleChildren(el, role: r)
                visibleRows.append(contentsOf: rows)
                return
            }
            for c in axChildren(el) { findTables(c, depth: depth + 1) }
        }
        findTables(mw, depth: 0)

        let minRowY = (mwFrame?.minY ?? 0) + 95
        var candidates: [(score: Int, y: CGFloat, pt: CGPoint, title: String)] = []
        var visibleTitles: [String] = []

        for row in visibleRows {
            guard let rf = axFrame(row), rf.width > 80, rf.height > 20 else { continue }
            let center = CGPoint(x: round(rf.midX), y: round(rf.midY))
            if center.y < minRowY || !pointInside(center, mwFrame, inset: 4) { continue }
            let info = extractRowTitle(row)
            let roomTitle = info.title
            if !roomTitle.isEmpty { visibleTitles.append(roomTitle) }

            let tLow = roomTitle.lowercased()
            let tNorm = normMatch(roomTitle)
            let titleExact = !roomTitle.isEmpty && (tLow == wantLow || (!wantNorm.isEmpty && tNorm == wantNorm))
            let titlePrefix = !roomTitle.isEmpty && (tLow.hasPrefix(wantLow) || (!wantNorm.isEmpty && tNorm.hasPrefix(wantNorm)))
            let titleContains = !roomTitle.isEmpty && (tLow.contains(wantLow) || (!wantNorm.isEmpty && tNorm.contains(wantNorm)))
            let anyContains = info.allTexts.contains {
                let l = $0.lowercased(), n = normMatch($0)
                return l.contains(wantLow) || (!wantNorm.isEmpty && n.contains(wantNorm))
            }

            if titleExact || titlePrefix || titleContains || anyContains {
                // Strong hierarchy: Exact room title (300) > Prefix title (220) > Title contains (160) > Preview/other text (60)
                // Plus top-order bonus so Row 1 beats lower rows!
                let topBonus = max(0, 40 - Int((center.y - minRowY) / 20))
                let base = titleExact ? 300 : (titlePrefix ? 220 : (titleContains ? 160 : 60))
                let score = base + topBonus - min(30, roomTitle.count)
                candidates.append((score: score, y: center.y, pt: center, title: roomTitle.isEmpty ? (info.allTexts.first ?? targetName) : roomTitle))
            }
        }

        candidates.sort { $0.score != $1.score ? $0.score > $1.score : $0.y < $1.y }
        if let best = candidates.first {
            postClick(pt: best.pt, clicks: 2)
            usleep(480_000)
            return [
                "ok": true,
                "matched": best.title,
                "x": Int(best.pt.x),
                "y": Int(best.pt.y),
                "visibleRows": Array(visibleTitles.prefix(8)),
            ]
        }
        return [
            "ok": false,
            "error": "검색 결과에서 '\(targetName)' 채팅방을 찾지 못했어요.",
            "visibleRows": Array(visibleTitles.prefix(8)),
        ]
    }
    outJSON(hitInfo)
}

func cmdFrontmost() {
    let bid = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
    let name = normNFC(NSWorkspace.shared.frontmostApplication?.localizedName ?? "")
    let pid = Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0)
    outJSON(["ok": true, "bundleId": bid, "name": name, "pid": pid])
}

func cmdActivate(_ a: Args) {
    let bid = a.positional.first ?? ""
    activateBundle(bid)
    outJSON(["ok": true])
}

func cmdPaste(_ a: Args) {
    let text = readStdinString()
    let doSubmit = a.bools.contains("submit")
    withPreservedPasteboard(text) {
        postKey(code: 9, flags: .maskCommand)
        usleep(130_000)
        if doSubmit {
            postKey(code: 36)
            usleep(110_000)
        }
    }
    outJSON(["ok": true])
}

func cmdKey(_ a: Args) {
    guard let raw = a.positional.first, let code = UInt16(raw) else { failJSON("keyCode required") }
    postKey(code: CGKeyCode(code), flags: parseModFlags(a.flags["mods"]))
    outJSON(["ok": true])
}

func cmdClickPt(_ a: Args) {
    guard let x = a.dbl(0), let y = a.dbl(1) else { failJSON("x y required") }
    postClick(pt: CGPoint(x: x, y: y), clicks: a.bools.contains("double") ? 2 : 1, right: a.bools.contains("right"))
    outJSON(["ok": true])
}

func cmdDrag(_ a: Args) {
    guard let x1 = a.dbl(0), let y1 = a.dbl(1), let x2 = a.dbl(2), let y2 = a.dbl(3) else { failJSON("x1 y1 x2 y2 required") }
    postDrag(
        p1: CGPoint(x: x1, y: y1),
        p2: CGPoint(x: x2, y: y2),
        steps: a.flagInt("steps") ?? 12,
        holdMs: a.flagInt("hold") ?? 60,
        flags: parseModFlags(a.flags["mods"])
    )
    outJSON(["ok": true])
}

func cmdScroll(_ a: Args) {
    let dx = Int32(a.flagInt("dx") ?? 0)
    let dy = Int32(a.flagInt("dy") ?? 0)
    let pt: CGPoint? = (a.flagDouble("x") != nil && a.flagDouble("y") != nil)
        ? CGPoint(x: a.flagDouble("x")!, y: a.flagDouble("y")!)
        : nil
    postScroll(dx: dx, dy: dy, at: pt)
    outJSON(["ok": true])
}

// MARK: - Main

let args = Args(CommandLine.arguments)
switch args.cmd {
case "windows": cmdWindows(args)
case "ax-tree": cmdAxTree(args)
case "menu-list": cmdMenuList(args)
case "menu-click": cmdMenuClick(args)
case "read-text": cmdReadText(args)
case "messages-sidebar": cmdMessagesSidebar(args)
case "focus-window": cmdFocusWindow(args)
case "click-element": cmdClickElement(args)
case "fill": cmdFill(args)
case "quick-jump": cmdQuickJump(args)
case "kakaotalk-open": cmdKakaoOpen(args)
case "frontmost": cmdFrontmost()
case "activate": cmdActivate(args)
case "paste": cmdPaste(args)
case "key": cmdKey(args)
case "click-pt": cmdClickPt(args)
case "drag": cmdDrag(args)
case "scroll": cmdScroll(args)
default:
    failJSON("unknown command: \(args.cmd)")
}
