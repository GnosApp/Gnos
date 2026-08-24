// macOS Dock right-click menu — adds a "New Window" item that opens a second
// main-app WebviewWindow (open_new_main_window in lib.rs).
//
// Why this is more than a config flag: Tauri 2.10 (and the tao windowing
// layer under it) only exposes dock VISIBILITY (`set_dock_visibility`) — no
// public API for dock menu CONTENT. AppKit calls `applicationDockMenu:` on
// whatever object is `NSApplication.sharedApplication.delegate`, which Tauri
// (via tao) installs and owns internally; there is no hook to contribute to
// it. The only way to answer that call is to add the selector directly to
// the delegate's Objective-C class at runtime, which is what this module
// does with the raw `class_addMethod` runtime function (`objc2::ffi`).
//
// This is undocumented-internals territory: it depends on the delegate
// object's class not already responding to `applicationDockMenu:` (true as
// of tao 0.35 / Tauri 2.10 — neither implements it), and on `NSApp.delegate()`
// being non-nil by the time `setup()` runs (true by construction — tao
// installs its delegate while building the event loop, before `setup()`'s
// closure ever executes). If a future tao/Tauri upgrade starts implementing
// `applicationDockMenu:` itself, `already_implemented` below catches that
// and this module backs off (logs, does nothing) rather than clobbering it.
//
// No live click-test was possible from the sandbox this was written in — the
// browser preview can't exercise Tauri/macOS APIs at all. Verify with a real
// `cargo tauri dev` (or built .app) run: quit to the dock, right-click the
// icon, confirm "New Window" appears and opens a second window.

#![cfg(target_os = "macos")]

use objc2::ffi::class_addMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSApplication, NSMenu, NSMenuItem};
use objc2_foundation::{NSObject, NSString};
use std::ffi::CString;
use std::sync::atomic::{AtomicPtr, Ordering};
use std::sync::OnceLock;

static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
// Raw pointers rather than `Retained<...>` — `NSMenu`/our target class are
// AppKit objects, which objc2 correctly refuses to let a plain `static`
// treat as `Sync` (they're not thread-safe to touch off the main thread).
// Every access to these pointers in this file happens on the main thread
// (AppKit only ever invokes `applicationDockMenu:` there), so storing the
// address as an integer/pointer — which IS `Send + Sync`, it's just a
// number — and reconstituting the `Retained` under a `MainThreadMarker` at
// each call site is sound. Both are intentionally leaked for the process
// lifetime (see build_menu/DOCK_MENU_TARGET init) rather than ever freed.
static DOCK_MENU: AtomicPtr<NSMenu> = AtomicPtr::new(std::ptr::null_mut());
static DOCK_MENU_TARGET: AtomicPtr<GnosDockMenuTarget> = AtomicPtr::new(std::ptr::null_mut());

/// Called once from `setup()`. Stashes the AppHandle (the dock-menu action
/// needs it later, from a callback AppKit invokes with no Tauri context of
/// its own) and patches `applicationDockMenu:` onto the app delegate's class.
pub fn install(app: &tauri::AppHandle) {
    let _ = APP_HANDLE.set(app.clone());

    let mtm = match MainThreadMarker::new() {
        Some(m) => m,
        None => {
            eprintln!("[Gnos] dock menu: install() called off the main thread, skipping");
            return;
        }
    };
    let ns_app = NSApplication::sharedApplication(mtm);
    let delegate: Option<Retained<AnyObject>> = unsafe { msg_send![&ns_app, delegate] };
    let Some(delegate) = delegate else {
        eprintln!("[Gnos] dock menu: NSApp has no delegate yet, skipping");
        return;
    };

    let class = delegate.class();
    let sel = sel!(applicationDockMenu:);

    // Don't stomp an existing implementation — if some future tao/Tauri
    // version starts answering this selector itself, defer to it rather
    // than silently replacing its menu with just ours.
    if class.instance_method(sel).is_some() {
        eprintln!("[Gnos] dock menu: delegate already implements applicationDockMenu:, skipping");
        return;
    }

    // "@@:@" = return NSObject*, self (id), _cmd (SEL), one NSObject* arg —
    // exactly `applicationDockMenu:`'s Cocoa signature: -(NSMenu*)application
    // DockMenu:(NSApplication*)sender.
    let types = CString::new("@@:@").unwrap();
    // SAFETY: `dock_menu_imp` implements that exact (id, SEL, id) -> id
    // signature. `class_addMethod` adds a NEW selector to the class (guarded
    // not to exist yet, above) rather than replacing one, so there's no
    // superclass/existing-IMP to preserve or chain to.
    let added = unsafe {
        class_addMethod(
            class as *const _ as *mut _,
            sel,
            std::mem::transmute::<
                unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut NSMenu,
                Imp,
            >(dock_menu_imp),
            types.as_ptr(),
        )
    };
    if !added.as_bool() {
        eprintln!("[Gnos] dock menu: class_addMethod for applicationDockMenu: failed");
    }
}

/// The actual `applicationDockMenu:` implementation. Builds the menu once
/// (lazily, on first dock right-click) and hands back the same instance
/// every time after — its content never changes, so there's nothing to
/// rebuild on repeat calls. AppKit calls this on the main thread (dock
/// interaction is always main-thread), so `MainThreadMarker::new()` here is
/// expected to succeed; the `None` arm is just defensive.
unsafe extern "C-unwind" fn dock_menu_imp(
    _this: *mut AnyObject,
    _cmd: Sel,
    _sender: *mut AnyObject,
) -> *mut NSMenu {
    let mtm = match MainThreadMarker::new() {
        Some(m) => m,
        None => return std::ptr::null_mut(),
    };
    let existing = DOCK_MENU.load(Ordering::Acquire);
    if !existing.is_null() {
        return existing;
    }
    let menu = build_menu(mtm);
    let ptr = Retained::into_raw(menu);
    DOCK_MENU.store(ptr, Ordering::Release);
    ptr
}

/// Returns the dock-menu target object, creating and leaking it on first use.
/// Leaked deliberately — it must outlive every future dock right-click for
/// the rest of the process's life, same as DOCK_MENU itself.
fn dock_menu_target(mtm: MainThreadMarker) -> *mut GnosDockMenuTarget {
    let existing = DOCK_MENU_TARGET.load(Ordering::Acquire);
    if !existing.is_null() {
        return existing;
    }
    let target = GnosDockMenuTarget::new(mtm);
    let ptr = Retained::into_raw(target);
    DOCK_MENU_TARGET.store(ptr, Ordering::Release);
    ptr
}

fn build_menu(mtm: MainThreadMarker) -> Retained<NSMenu> {
    unsafe {
        let menu = NSMenu::new(mtm);
        let title = NSString::from_str("New Window");
        let key = NSString::from_str("");
        let item = NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &title,
            Some(sel!(gnosDockNewWindow:)),
            &key,
        );
        let target_ptr = dock_menu_target(mtm) as *mut AnyObject;
        let target = &*target_ptr;
        item.setTarget(Some(target));
        menu.addItem(&item);
        menu
    }
}

objc2::define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "GnosDockMenuTarget"]
    struct GnosDockMenuTarget;

    impl GnosDockMenuTarget {
        #[unsafe(method(gnosDockNewWindow:))]
        fn __new_window(&self, _sender: *mut AnyObject) {
            if let Some(app) = APP_HANDLE.get() {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = crate::open_new_main_window(app).await;
                });
            }
        }
    }
);

impl GnosDockMenuTarget {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm);
        unsafe { msg_send![this, init] }
    }
}
