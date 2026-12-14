// The program's own file has to carry the icon, at every size Windows asks
// for. Without this the exe has no icon resource at all, and the only icon on
// screen is the 256px one handed to the window at runtime, which Windows
// shrinks to a 24px taskbar button: that is the blur.
fn main() {
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        // EXPERIMENT: the icon embed is off to see whether it is what the
        // taskbar rejects. Restore with res.set_icon("../packaging/uno.ico");
        res.set("ProductName", "Uno");
        res.set("FileDescription", "Uno");
        // Loud on purpose: an exe without its icon is a regression nobody
        // sees until it is on someone's taskbar.
        res.compile().expect("the icon has to be embedded");
    }
}
