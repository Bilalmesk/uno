# Best of the field

Eleven clients, one decision per project: what that project does better than the
others, and what Uno takes from it. This is the design brief, not a wish list, so
each line ends in a decision and the ones we are not building say why.

Sources: the projects' own READMEs (fetched 14 December 2026) plus their published
feature lists. Where a claim is about behaviour rather than a documented feature,
it is marked *(observed)*.

## What each one wins on

| Project | What it does better than the rest | Decision |
| --- | --- | --- |
| **Telegram Desktop** (tdesktop) | The baseline everything else is judged against: native speed, every feature, years of edge cases. Its weakness is that it looks and behaves like 2015 and you cannot change much. | **Adopt the behaviour, not the shell.** Every interaction in Uno should match what a tdesktop user already knows: same shortcuts, same context menu order, same unread semantics. Native-window polish (multi-window, tray, autostart) is M3 work. |
| **AyuGram Desktop** | The deepest customisation of any fork: font control, wide messages, context-menu editing, message shot, streamer mode, peer IDs, GIF controls. Its ghost mode and saved history are the reason it exists, and both are forbidden by the API terms. | **Take the whole local half.** Every item in `PARITY.md` §9.2 is in scope. Skip ghost mode, anti-recall and local premium: they are server-visible lies, and §9.1 explains what they cost. |
| **64Gram** | Proved the boring thing matters: a maintained 64-bit Windows build with small fixes, distributed cleanly (winget, scoop, portable). | **Distribution discipline.** Signed `.exe`, `.msi`, winget manifest, and a version number that means something. This is a release-engineering task, not a feature. |
| **Kotatogram** | The experimental branch of tdesktop: font customisation, message filters, bubble options, and a habit of shipping settings nobody else dares to. | **Steal the settings philosophy**: expose the knob, default it to Telegram's behaviour. Font family and size, bubble width, and density come from here. |
| **Materialgram** | The best-looking fork: Material 3 spacing, rounded surfaces, coherent colour. Proves a chat client can feel modern without losing density. | **Adopt the visual language, not the framework.** Uno's CSS already uses a Material-ish elevation and radius scale; finish it with a proper type scale and a Material-style switch component. |
| **exDesktop** | "Material Design Expressive" plus community features from several forks in one build, with deep customisation and a streamer mode. | **Adopt streamer mode and the customisation menu layout.** Skip bundling other forks' forbidden features, which is where it gets its risk. |
| **SereinGram** | A lighter, calmer fork aimed at people who find tdesktop busy. | **Adopt the restraint**: fewer simultaneous badges, quieter unread treatment. Uno should not shout. |
| **Unigram** | The best Windows-native client: proper acrylic/mica surfaces, native context menus, buttery scrolling, and a settings page that reads like a native app. | **Adopt the native-feel target.** On Windows, Uno should use the OS scrollbar, the OS context menu, and system light/dark, not a browser imitation. M3. |
| **Telegram Web A** (telegram-tt) | The engineering benchmark: Web Workers, WASM, multi-level caching, optimistic and progressive UI, custom framework, near-zero dependencies. It is what "fast in a browser" looks like. | **Adopt three techniques now**: optimistic send (done), progressive media (thumbnail then full, done), and a cache-first read path (done). Worker offloading for the message list is M3. |
| **Telegram Web K** (tweb) | The most feature-complete web client: everything tdesktop does, in a browser, with a small bundle. | **Adopt its list virtualisation approach** when the message list needs to hold 10k rows. Not needed at v0.1 sizes. |
| **Telegram Desktop (official)** | Trust: it is the client Telegram tests against. | **Never diverge silently.** If Uno does something differently, it says so in the setting that changed it. |

## The brief, in order

1. **Be tdesktop first.** Every core interaction matches what a Telegram user
   already has in their fingers. No invented gestures.
2. **Look like Materialgram, feel like Unigram.** Material spacing and surfaces,
   native scrollbars and menus on Windows.
3. **Customise like AyuGram, minus the lies.** Fonts, widths, menu contents,
   streamer mode, message shot: all local, all safe.
4. **Ship like 64Gram.** Signed installer, real version numbers, winget.
5. **Be fast like Web A.** Optimistic UI, cache-first reads, progressive media,
   and never block the window on the network.

## Out of scope, and why

| Item | Why not |
| --- | --- |
| Ghost mode, anti-recall, saved deleted messages, local premium | Telegram API ToS 1.4 forbids them by name, and enforcement is against the api_id holder. `PARITY.md` §9.1. |
| Screenshots in secret chats, TTL media resurrection | Same clause; they defeat a guarantee the other person is relying on. |
| Bundling another client's code | Every fork listed is GPL-3.0 and tdesktop-derived C++/Qt; Uno is Go and a browser UI. Reading them for behaviour is fine, copying code is not. |
| A custom MTProto stack | gotd/td is maintained, tested against real servers, and speaks the same protocol. Writing our own is a year of work for no user-visible gain. |
| Native toolkit (Qt/GTK) UI | The environment cannot build or run one here, and a browser UI keeps Uno one binary on Windows, macOS and Linux. Revisit only if a native shell becomes the top complaint. |
| Voice and video calls | Real work (WebRTC plus a signalling path), and it is a whole milestone on its own. M5, and it is listed in `PARITY.md` as missing rather than promised. |
