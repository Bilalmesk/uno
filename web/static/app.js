/* Uno UI. Vanilla JS on purpose: no build step, no framework, one file. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const accountView = { snapshot: null, negotiated: false, changing: false };

// Preserve every original preference/draft key for the first profile. Other
// profiles cannot restore a draft or preference even with the same peer ID.
function profileKey(key) {
  const profile = accountView.snapshot?.active;
  return profile && profile !== 'primary' ? 'uno-profile:' + profile + ':' + key : key;
}

const state = {
  status: null,
  dialogs: [],
  // Chats whose hidden messages the reader asked to see, and how many this chat
  // holds out of sight. Both are views, not data: the messages stay in
  // state.messages and only the drawing depends on them.
  showHidden: {},
  hiddenCount: 0,
  chatFolders: { filters: [] },
  folderAccount: null,
  peers: {},
  active: null,
  // Sending without a sound is a mode the composer shows, so it survives
  // between messages until it is turned off again.
  silent: false,
  chatLoad: 0,
  pendingHistory: null,
  pendingOlderHistory: null,
  pendingNewerHistory: null,
  searchPeer: null,
  searchRequest: 0,
  searchTarget: 0,
  searchFilter: 'all',
  searchSender: '',
  searchSenderEntry: null,
  searchDays: 0,
  searchSnapshot: null,
  // Which half of the search is in front of the reader: the cached messages
  // ('local') or Telegram's public directory ('public'). Local is the default
  // every time the palette opens, because the directory is the only search here
  // that leaves this machine.
  searchScope: 'local',
  everywhereSnapshot: null,
  everywhereRequest: 0,
  everywhereWaitUntil: 0,
  worldRequest: 0,
  worldSnapshot: null,
  // The flood wait belongs to the account and the scope, not to the answer that
  // was refused: a new keystroke replaces the snapshot, and a wait stored on the
  // snapshot went with it. This one outlives the view and the palette.
  worldWaitUntil: 0,
  worldWaitTimer: null,
  // Which account the wait above belongs to. enterApp adopts a session here.
  worldAccount: null,
  readOutboxByPeer: new Map(),
  messages: [],
  readOutbox: 0,
  readInbox: 0,
  // A chat that has never been read reports a floor of zero, which is a fact
  // about the chat and not a missing answer: without this bit the unread
  // divider could not be drawn for the one chat where everything is unread.
  readInboxKnown: false,
  folder: 'all',
  chatFocus: null,
  // peer key -> transient typing label and expiry for this session.
  typingPeers: new Map(),
  // "peer:msg_id" -> the option a vote in flight is for, so a double click
  // cannot send twice. Cleared when the answer arrives either way.
  pollVotes: new Map(),
  replyTo: null,
  about: null,
  // New messages from chats you are not reading, newest first.
  notifications: [],
  // Withdrawals the shell refused, by account and chat, so the same failure is
  // said once instead of on every read.
  toastWithdrawFailures: new Set(),
  hiddenTimedServices: new Set(),
  selectMode: false,
  selection: new Set(),
  forwardIDs: [],
  loadingOlder: false,
  loadingNewer: false,
  hasMore: true,
  historyBefore: null,
  // The message list keeps a window of what is on screen instead of the whole
  // chat: memFrom is the index in state.messages of the first bubble in the
  // DOM, and msgCtx is the day, last sender and unread divider the next bubble
  // depends on. See the message list section below.
  memFrom: 0,
  memTo: 0,
  msgCtx: null,
};

/* ---------- helpers ---------- */

/* ---------- language ---------- */

// The interface speaks English or Arabic. Strings are keyed by their English
// text, so a string with no Arabic entry shows in English instead of breaking.
// Changing the language reloads the page: nothing half-translated is left on
// screen, and nothing needs to remember which words were already swapped.
const LANGS = { en: 'English', ar: 'العربية' };
const AR = {
  'Stickers': 'الملصقات', 'Sticker packs': 'حزم الملصقات',
  'Loading stickers…': 'جارٍ تحميل الملصقات…',
  'This pack has no stickers.': 'لا توجد ملصقات في هذه الحزمة.',
  'No sticker packs yet. Add one from a sticker link and it appears here.': 'لا توجد حزم ملصقات بعد. أضف واحدة من رابط ملصق وستظهر هنا.',
  'Loading the Vault index…': 'جارٍ تحميل فهرس الخزنة…',
  'Scanning this channel for the Vault…': 'جارٍ فحص هذه القناة للخزنة…',
  'Scan paused. Progress saved.': 'توقف الفحص. تم حفظ التقدم.',
  'Resume scan': 'استئناف الفحص',
  'Uno could not scan this channel. Try again.': 'تعذّر فحص هذه القناة. حاول مجددًا.',
  'This channel is already scanning. Wait for it to finish and try again.': 'يجري فحص هذه القناة بالفعل. انتظر انتهاء الفحص ثم حاول مجددًا.',
  'Posts indexed in this scan: {count}.': 'عدد المنشورات التي فُهرست في هذا الفحص: {count}.',
  'Index saved through message {id}. Indexed series: {count}.': 'حُفظ الفهرس حتى الرسالة {id}. عدد المسلسلات المفهرسة: {count}.',
  'Last scan finished. Indexed series: {count}.': 'اكتمل آخر فحص. عدد المسلسلات المفهرسة: {count}.',
  'Indexed series so far: {count}. Select Scan channel to continue.': 'عدد المسلسلات المفهرسة حتى الآن: {count}. اختر «فحص القناة» للمتابعة.',
  'Nothing indexed here yet. Select Scan channel.': 'لم تُفهرس أي منشورات هنا بعد. اختر «فحص القناة».',
  'No series in this index yet.': 'لا توجد مسلسلات في هذا الفهرس بعد.',
  'Indexed here': 'المفهرس هنا',
  'No scan has finished for this channel yet.': 'لم يكتمل فحص هذه القناة بعد.',
  'No posts are indexed here.': 'لا توجد منشورات مفهرسة هنا.',
  'Showing indexed posts before a scan has finished.': 'تُعرض المنشورات المفهرسة قبل اكتمال الفحص.',
  'Indexed posts': 'المنشورات المفهرسة',
  'Indexed variants': 'النُسخ المفهرسة',
  'Known size total': 'إجمالي الأحجام المعروفة',
  'Variants with unknown size': 'النُسخ مجهولة الحجم',
  'Reading the Vault index…': 'جارٍ قراءة فهرس الخزنة…',
  'Waiting for the channel scan to finish…': 'في انتظار انتهاء فحص القناة…',
  'Uno could not read the Vault index.': 'تعذّرت قراءة فهرس الخزنة.',
  'Telegram invite': 'دعوة تيليجرام', 'Telegram group': 'مجموعة تيليجرام',
  'Public channel': 'قناة عامة',
  'You are previewing this channel. Join to post and to keep it in your chats.': 'أنت تعاين هذه القناة. انضم للنشر وللاحتفاظ بها في محادثاتك.',
  'Asking Telegram to join this channel…': 'جارٍ الطلب من تيليجرام الانضمام إلى هذه القناة…',
  'Joined on Telegram.': 'تم الانضمام في تيليجرام.',
  'that chat is private': 'هذه المحادثة خاصة',
  'that chat cannot be opened from here': 'لا يمكن فتح هذه المحادثة من هنا',
  'You have reached your Telegram channel limit. Leave another chat first.': 'بلغت الحد الأقصى لقنوات تيليجرام. غادر محادثة أخرى أولًا.',
  'Telegram has restricted this account in this channel.': 'فرض تيليجرام قيودًا على هذا الحساب في هذه القناة.',
  'Could not confirm membership. Reopen this channel to check.': 'تعذّر تأكيد العضوية. أعد فتح القناة للتحقّق.',
  'Could not join this channel. Try again.': 'تعذّر الانضمام إلى هذه القناة. حاول مجددًا.',
  'Joining…': 'جارٍ الانضمام…',
  'Join': 'انضمام', 'Request to join': 'طلب الانضمام',
  'Join this chat with your current Telegram account.': 'انضم إلى هذه المحادثة بحساب تيليجرام الحالي.',
  'An admin must approve your request before you can open this chat.': 'يجب أن يوافق مشرف على طلبك قبل أن تتمكن من فتح هذه المحادثة.',
  'Sending to Telegram… Closing this card will not cancel the request.': 'جارٍ الإرسال إلى تيليجرام… لن يؤدي إغلاق البطاقة إلى إلغاء الطلب.',
  'Request sent. A Telegram admin needs to approve it.': 'أُرسل الطلب. يحتاج إلى موافقة مشرف في تيليجرام.',
  
  'Telegram could not check this invite.': 'تعذّر على تيليجرام التحقق من هذه الدعوة.',
  'This Telegram invite is invalid or has expired.': 'دعوة تيليجرام هذه غير صالحة أو انتهت صلاحيتها.',
  'This invite needs a Telegram step Uno does not support.': 'تتطلب هذه الدعوة خطوة في تيليجرام لا يدعمها أونو.',
  'Uno does not support joining with a Telegram Stars subscription.': 'لا يدعم أونو الانضمام باشتراك نجوم تيليجرام.',
  'This invite changed. Close this card and open the link again.': 'تغيّرت الدعوة. أغلق هذه البطاقة وافتح الرابط مجددًا.',
  'Could not confirm the join. Check your chats before trying again.': 'تعذّر تأكيد الانضمام. تحقّق من محادثاتك قبل المحاولة مجددًا.',

  'Add Folder': 'إضافة مجلد',
  'Do you want to add the chat folder {name} and join its groups and channels?': 'هل تريد إضافة مجلد المحادثات {name} والانضمام إلى مجموعاته وقنواته؟',
  'This folder is already in your chat folders.': 'هذا المجلد موجود بالفعل في مجلدات محادثاتك.',
  '1 chat to join': 'محادثة واحدة للانضمام',
  '{n} chats to join': '{n} محادثات للانضمام',
  'Select All': 'تحديد الكل', 'Deselect All': 'إلغاء تحديد الكل',
  'Add {name}': 'إضافة {name}', 'Add {name} {n}': 'إضافة {name} {n}',
  'Asking Telegram to add this folder…': 'جارٍ الطلب من تيليجرام إضافة هذا المجلد…',
  'Folder added on Telegram.': 'تمت إضافة المجلد في تيليجرام.',
  'New chats are available in {name}. Choose which ones to add.': 'توجد محادثات جديدة في {name}. اختر ما تريد إضافته.',
  'Already in your chat folders: {name}.': 'موجود بالفعل في مجلدات محادثاتك: {name}.',
  'Closing this dialog won’t cancel an already sent request.': 'لن يؤدي إغلاق هذه النافذة إلى إلغاء طلب تم إرساله.',

  'Add chats': 'إضافة محادثات',
  'Already added': 'مضافة بالفعل',
  'Not available': 'غير متاحة',
  'No selected chats are still available. Reopen the link to check again.': 'لم تعد المحادثات المحددة متاحة. افتح الرابط مجددًا للتحقق.',
  'No chats are available to add from this folder link.': 'لا توجد محادثات متاحة للإضافة من رابط هذا المجلد.',
  'Chats added on Telegram.': 'تمت إضافة المحادثات في تيليجرام.',
  'Some selected chats were no longer available.': 'لم تعد بعض المحادثات المحددة متاحة.',

  'Telegram could not read this folder link.': 'تعذّر على تيليجرام قراءة رابط هذا المجلد.',
  'This folder link is not available any more.': 'رابط هذا المجلد لم يعد متاحًا.',
  '{n} members': '{n} عضوًا', '{n} subscribers': '{n} مشتركًا',
  'contact': 'جهة اتصال',

  'Support report': 'تقرير الدعم',
  'The report holds this build’s version and platform, the connection state, counts of chats and peers, and for the last failed upload and the last failed thumbnail: the error text, the file size and a pseudonymous chat reference. It holds nothing else about your messages, and the raw log is separate and off.': 'يحتوي التقرير على إصدار هذا البناء والمنصّة، وحالة الاتصال، وعدد المحادثات والأقران، ولآخر محاولة رفع فاشلة وآخر صورة مصغّرة فاشلة: نص الخطأ، وحجم الملف، ومرجع محادثة مستعار. ولا يحتوي أي شيء آخر عن رسائلك، والسجل الخام منفصل ومتوقف.','Review support report': 'معاينة تقرير الدعم',
  'Copy reviewed report': 'نسخ التقرير بعد معاينته',
  'Support report unavailable. No private data was copied.': 'تقرير الدعم غير متاح. لم تُنسخ أي بيانات خاصة.',
  'Report copied.': 'نُسخ التقرير.',
  'Could not copy. You can select the preview instead.': 'تعذّر النسخ. يمكنك تحديد نص المعاينة بدلًا من ذلك.',
  'Private log (separate from the report)': 'سجل خاص (منفصل عن التقرير)',
  'The last 200 log lines can contain chat names and recent messages from this device, including other profiles.': 'قد تتضمن آخر ٢٠٠ سطر من السجل أسماء المحادثات ورسائل حديثة من هذا الجهاز، بما فيها بيانات حسابات أخرى.',
  'I want to copy these private log lines separately.': 'أريد نسخ هذه الأسطر الخاصة من السجل بشكل منفصل.',
  'Copy private log': 'نسخ السجل الخاص',
  'Private log copied.': 'نُسخ السجل الخاص.',
  'Could not copy the private log.': 'تعذّر نسخ السجل الخاص.',
  'Minimize': 'تصغير', 'Maximize': 'تكبير', 'Close': 'إغلاق',
  'Starting Uno…': 'جارٍ تشغيل Uno…', 'Try again': 'حاول مرة أخرى', 'Copy diagnostics': 'نسخ معلومات التشخيص',
  'an unofficial Telegram client': 'عميل تيليجرام غير رسمي',
  'Connect your developer key': 'اربط مفتاح المطور الخاص بك',
  'Open my.telegram.org/apps': 'افتح my.telegram.org/apps',
  'API ID': 'معرّف API', 'API hash': 'مفتاح API (hash)', 'Save and connect': 'حفظ واتصال',
  'Your phone number': 'رقم هاتفك', 'Phone': 'الهاتف', 'Send login code': 'أرسل رمز الدخول',
  'Enter the code': 'أدخل الرمز', 'Telegram sent you a login code.': 'أرسل لك تيليجرام رمز الدخول.',
  'Code': 'الرمز', 'Sign in': 'تسجيل الدخول', 'Send the code again': 'أعد إرسال الرمز',
  'Call me with the code instead': 'اتصل بي لإعطائي الرمز',
  'Create your account': 'أنشئ حسابك', 'First name': 'الاسم الأول', 'Last name': 'اسم العائلة',
  'Last name (optional)': 'اسم العائلة (اختياري)', 'Create account': 'إنشاء حساب',
  'Two-step password': 'كلمة المرور بخطوتين', 'Telegram two-step password': 'كلمة مرور تيليجرام بخطوتين',
  'Your password': 'كلمة المرور', 'Show': 'إظهار', 'Connecting to Telegram…': 'جارٍ الاتصال بتيليجرام…',
  'Archived chats': 'المحادثات المؤرشفة',
  'Voice call': 'مكالمة صوتية', 'Video call': 'مكالمة فيديو', 'Start call': 'بدء المكالمة',
  'End call': 'إنهاء المكالمة',
  'Turn off camera': 'إيقاف الكاميرا', 'Turn on camera': 'تشغيل الكاميرا',
  'Connecting…': 'جارٍ الاتصال…', 'Calling…': 'جارٍ الاتصال…', 'Preparing devices…': 'جارٍ تجهيز الأجهزة…',
  'The call could not connect.': 'تعذّر إجراء المكالمة.',
  'Telegram does not allow a direct call with this person.': 'لا يسمح تيليجرام بمكالمة مباشرة مع هذا الشخص.',
  'Check microphone and camera permissions.': 'تحقّق من أذونات الميكروفون والكاميرا.',
  'Direct calls can reveal your IP address to the other person. Telegram relay calls are unavailable.': 'قد يرى الطرف الآخر عنوان IP الخاص بك في المكالمات المباشرة. المكالمات عبر خوادم الترحيل في تيليجرام غير متاحة.',
  'Chats': 'المحادثات', 'Main navigation': 'التنقل الرئيسي', 'Settings': 'الإعدادات', 'Close settings': 'إغلاق الإعدادات', 'Account': 'الحساب',
  // The keyboard shortcuts page in Settings. Keys keep their Latin names, because
  // that is what is printed on the keyboard; only the sentences are translated.
  'Keyboard shortcuts': 'اختصارات لوحة المفاتيح',
  'Shortcuts available in Uno.': 'الاختصارات المتاحة في أونو.',
  'More shortcuts below': 'مزيد من الاختصارات أدناه',
  'These are the keys Uno answers to today. Each one is what the app actually does, not a plan.': 'هذه هي المفاتيح التي يستجيب لها أونو اليوم. كل واحد منها هو ما يفعله التطبيق فعلاً، لا خطة.',
  'The two search shortcuts work once Settings is closed: while a window like this one is open, Uno leaves the keyboard to it.': 'اختصارا البحث يعملان بعد إغلاق الإعدادات: ما دامت نافذة مثل هذه مفتوحة، يترك أونو لوحة المفاتيح لها.',
  'Search all chats': 'البحث في كل المحادثات',
  'Search inside the open chat': 'البحث داخل المحادثة المفتوحة',
  'Close the search, cancel a selection, or close what is open': 'إغلاق البحث، أو إلغاء التحديد، أو إغلاق ما هو مفتوح',
  'Send the message you have written': 'إرسال الرسالة التي كتبتها',
  'Start a new line instead of sending': 'بدء سطر جديد بدل الإرسال',
  'Move through the chat list one chat at a time': 'التنقل في قائمة المحادثات محادثة واحدة في كل مرة',
  'Move through the chat list a screen at a time': 'التنقل في قائمة المحادثات شاشة واحدة في كل مرة',
  'Jump to the first or last chat in the list': 'الانتقال إلى أول محادثة أو آخرها في القائمة',
  'With the chat list focused, jump to the next chat whose name starts with it': 'عند التركيز على قائمة المحادثات، الانتقال إلى المحادثة التالية التي يبدأ اسمها بهذا الحرف',
  "Open the selected chat's menu": 'فتح قائمة المحادثة المحددة',
  'A letter': 'حرف',
  'On macOS, Command takes the place of Ctrl in the two search shortcuts.': 'على macOS، يحل Command محل Ctrl في اختصاري البحث.',
  'Switch Telegram account': 'تبديل حساب تيليجرام', 'Telegram accounts': 'حسابات تيليجرام',
  'Switch accounts': 'تبديل الحسابات', 'Add account': 'إضافة حساب', 'Current': 'الحالي',
  'Account settings': 'إعدادات الحساب',
  'Saved Messages': 'الرسائل المحفوظة', 'Your personal chat': 'محادثتك الشخصية',
  'Folder icon': 'أيقونة المجلد', 'Folder icon…': 'أيقونة المجلد…', 'Icons': 'الأيقونات',
  'Use Telegram icon': 'استخدام أيقونة تيليجرام', 'Reset all folder icons': 'إعادة ضبط أيقونات المجلدات',
  'Folder': 'مجلد', 'Star': 'نجمة', 'Work': 'عمل', 'Chat': 'محادثة', 'Notifications': 'الإشعارات',
  'Saved': 'المحفوظات', 'Favourites': 'المفضلة', 'Quick': 'سريع', 'Pinned': 'مثبّت', 'Gifts': 'الهدايا',
  'Person': 'شخص',
  'Finish signing in': 'أكمل تسجيل الدخول', 'No saved name': 'لا يوجد اسم محفوظ',
  'Username': 'اسم المستخدم', 'Phone number': 'رقم الهاتف', 'Device name': 'اسم الجهاز',
  'Not signed in': 'لم يتم تسجيل الدخول',
  'Telegram profile': 'الملف الشخصي في تيليجرام', 'Update your name and bio.': 'حدّث اسمك ونبذتك.',
  'Edit my profile': 'تعديل ملفي الشخصي', 'Bio': 'النبذة',
  'Your name is visible on Telegram. Who can see your bio depends on your Telegram privacy settings.': 'يظهر اسمك في تيليجرام. تعتمد رؤية نبذتك على إعدادات الخصوصية في تيليجرام.',
  '{used} of {limit} characters': '{used} من {limit} حرفًا',
  'Loading your Telegram profile…': 'جارٍ تحميل ملفك الشخصي من تيليجرام…',
  'Could not load your Telegram profile.': 'تعذّر تحميل ملفك الشخصي من تيليجرام.',
  'Saving your Telegram profile…': 'جارٍ حفظ ملفك الشخصي في تيليجرام…',
  'Enter a valid first and last name.': 'أدخل اسمًا أول صالحًا واسم عائلة صالحًا إن أردت إضافته.',
  'The bio is too long or contains unsupported characters.': 'النبذة طويلة جدًا أو تتضمن أحرفًا غير مدعومة.',
  'Could not confirm the save. Reopen your profile to check Telegram before trying again.': 'تعذّر تأكيد الحفظ. أعد فتح ملفك الشخصي للتحقق من تيليجرام قبل المحاولة مجددًا.',
  'Profile saved to Telegram.': 'تم حفظ الملف الشخصي في تيليجرام.',
  'You’re signed out, but Uno couldn’t clear all cached chats and media for this account.': 'تم تسجيل خروجك، لكن أونو لم يتمكّن من إزالة جميع المحادثات والوسائط المخزّنة محليًا لهذا الحساب.',
  'Uno could not remove this profile’s saved sign-in. Retry before restarting or switching accounts.': 'لم يتمكّن أونو من إزالة تسجيل الدخول المحفوظ لهذا الملف الشخصي. أعد المحاولة قبل إعادة التشغيل أو تبديل الحساب.',
  'Retry local sign-out cleanup': 'إعادة محاولة إكمال تسجيل الخروج على هذا الجهاز',
  'This device may still have the saved sign-in. Please retry.': 'قد يظل تسجيل الدخول محفوظًا على هذا الجهاز. يُرجى إعادة المحاولة.',
  'Telegram could not be told, so the session may still be listed on your account.': 'تعذّر إبلاغ تيليجرام، لذا قد تظل الجلسة ظاهرة في حسابك.',
  'Retry cache cleanup': 'إعادة محاولة مسح البيانات المخزّنة محليًا',
  'Local cleanup did not finish. You are still signed out.': 'لم يكتمل المسح المحلي. لا تزال مسجّلًا للخروج.',
  'Could not confirm Telegram sign-out. The local cache was not cleared.': 'تعذّر تأكيد تسجيل الخروج من تيليجرام. لم تُمسح البيانات المخزّنة محليًا.',
  'Switching account…': 'جارٍ تبديل الحساب…', 'Preparing a new account…': 'جارٍ إعداد حساب جديد…',
  'Could not change accounts.': 'تعذّر تغيير الحساب.',
  'Connected': 'متصل', 'Search chats and messages': 'ابحث في المحادثات والرسائل',
  'All': 'الكل', 'Unread': 'غير المقروءة', 'Groups': 'المجموعات', 'Channels': 'القنوات',
  'Chat folders': 'مجلدات المحادثات', 'Unread chats': 'المحادثات غير المقروءة', 'Telegram folder': 'مجلد تيليجرام', 'Archive': 'الأرشيف', 'Retry': 'إعادة المحاولة',
  'Back to chats': 'العودة إلى المحادثات', 'Chat archived.': 'أُرشفت المحادثة.', 'Chat unarchived.': 'أُخرجت المحادثة من الأرشيف.',
  'Pick a conversation': 'اختر محادثة', 'Choose a chat on the left to start reading.': 'اختر محادثة من القائمة لبدء القراءة.',
  'Search in this chat': 'بحث في هذه المحادثة', 'Series in this channel': 'المسلسلات في هذه القناة',
  'Reload history': 'إعادة تحميل السجل', 'Cached search result': 'نتيجة بحث من الذاكرة المحلية',
  'First unread message': 'أول رسالة غير مقروءة',
  'Confirming read…': 'جارٍ تأكيد القراءة…',
  'Retry read confirmation': 'إعادة محاولة تأكيد القراءة',
  'Could not confirm the read.': 'تعذّر تأكيد القراءة.',
  'Read not yet confirmed.': 'لم تُؤكّد القراءة بعد.',
  'Could not open the first unread message. Your unread messages are unchanged.': 'تعذّر فتح أول رسالة غير مقروءة. لم تتغيّر رسائلك غير المقروءة.',
  'Telegram did not answer with the unread messages. Opened the newest ones instead.': 'لم يجب تيليجرام بالرسائل غير المقروءة. فُتحت أحدث الرسائل بدلاً منها.',
  'Uno couldn’t refresh your chat list.': 'لم يتمكن Uno من تحديث قائمة محادثاتك.',
  'Uno refreshed your chat list, but some older messages may not be there.': 'حدّث Uno قائمة محادثاتك، لكن قد لا تكون بعض الرسائل الأقدم موجودة.',
  'Photo': 'صورة',
  'This photo is not on this device.': 'هذه الصورة غير موجودة على هذا الجهاز.', 'Sticker': 'ملصق', 'Preview unavailable': 'المعاينة غير متوفرة',
  'Loading preview…': 'جارٍ تحميل المعاينة…', 'Retry preview': 'إعادة محاولة المعاينة',
  'Unsupported attachment': 'مرفق غير مدعوم',
  'Uno cannot show this kind of message yet.': 'لا يستطيع أونو عرض هذا النوع من الرسائل بعد.',
  'Telegram sent this message without its photo.': 'أرسل تيليجرام هذه الرسالة بدون صورتها.',
  'Telegram sent this message without its file.': 'أرسل تيليجرام هذه الرسالة بدون ملفها.',
  'Telegram sent this message without its content.': 'أرسل تيليجرام هذه الرسالة بدون محتواها.',
  'A gift was sent here.': 'أُرسلت هدية في هذه المحادثة.',
  'A gift code was sent here.': 'أُرسل رمز هدية في هذه المحادثة.',
  'A giveaway was posted here.': 'نُشر سحب في هذه المحادثة.',
  'A giveaway finished here.': 'انتهى سحب في هذه المحادثة.',
  'A prize was awarded here.': 'مُنحت جائزة في هذه المحادثة.',
  'A service message.': 'رسالة خدمة.', 'OK': 'حسناً',
  'Go to the original message': 'الانتقال إلى الرسالة الأصلية',
  'Press to load the original message': 'اضغط لتحميل الرسالة الأصلية',
  'That message is not in this chat any more.': 'هذه الرسالة لم تعد في هذه المحادثة.',
  'Custom emoji reactions need Telegram Premium.': 'تفاعلات الرموز المخصّصة تحتاج تيليجرام بريميوم.',
  'A message was pinned here.': 'تم تثبيت رسالة هنا.',
  'Someone joined the chat.': 'انضم أحدهم إلى المحادثة.',
  'Someone left the chat.': 'غادر أحدهم المحادثة.',
  'A call started here.': 'بدأت مكالمة هنا.',
  'A call ended here.': 'انتهت مكالمة هنا.',
  'A video chat happened here.': 'جرت مكالمة فيديو هنا.',
  /* A call card says what happened in a sentence, not a code. */
  'You answered a call': 'أجبت على مكالمة', 'You answered a video call': 'أجبت على مكالمة فيديو',
  'You called': 'اتصلت', 'You made a video call': 'أجريت مكالمة فيديو',
  'You missed a call': 'فاتتك مكالمة', 'You missed a video call': 'فاتتك مكالمة فيديو',
  'You called, no answer': 'اتصلت، لا إجابة',
  'Call ended': 'انتهت المكالمة', 'Video call ended': 'انتهت مكالمة الفيديو',
  'Incoming call': 'مكالمة واردة', 'Outgoing call': 'مكالمة صادرة',
  'Incoming video call': 'مكالمة فيديو واردة', 'Outgoing video call': 'مكالمة فيديو صادرة',
  'The line was busy': 'كان الخط مشغولًا',
  'The call was cut off': 'انقطعت المكالمة', 'The video call was cut off': 'انقطعت مكالمة الفيديو',
  'The call moved to a group call': 'انتقلت المكالمة إلى مكالمة جماعية',
  'The chat title changed.': 'تغيّر عنوان المحادثة.',
  'The chat photo changed.': 'تغيّرت صورة المحادثة.', 'This message could not be shown.': 'تعذّر عرض هذه الرسالة.',
  'The auto-delete timer changed.': 'تغيّر مؤقت الحذف التلقائي.',
  'Someone took a screenshot.': 'أخذ أحدهم لقطة شاشة.',
  'A game score was posted.': 'نُشرت نتيجة لعبة.',
  'The chat was created.': 'أُنشئت المحادثة.',
  'Someone joined Telegram.': 'انضم أحدهم إلى تيليجرام.',
  'The chat history was cleared.': 'مُسح سجل المحادثة.',
  'A payment was sent.': 'أُرسل دفع.',
  'Someone came near.': 'اقترب أحدهم.',
  'The bot was allowed to send direct messages.': 'سُمح للروبوت بإرسال رسائل مباشرة.',
  'The topic changed.': 'تغيّر الموضوع.',
  'File': 'ملف', 'Audio': 'صوت', 'Video': 'فيديو', 'Play': 'تشغيل',
  'Download video': 'تنزيل الفيديو', 'Waiting for video save…': 'بانتظار حفظ الفيديو…',
  'Video saved.': 'تم حفظ الفيديو.',
  'Uno could not confirm that the video was saved.': 'لم يتمكن Uno من تأكيد حفظ الفيديو.',
  'The video could not be saved.': 'تعذر حفظ الفيديو.',
  'Telegram does not allow saving this video.': 'لا يسمح تيليجرام بحفظ هذا الفيديو.',
  'That video is no longer available to save.': 'لم يعد هذا الفيديو متاحًا للحفظ.',
  'Connect to Telegram to verify that this video can be saved.': 'اتصل بتيليجرام للتحقق من إمكانية حفظ هذا الفيديو.',
  'Video message': 'رسالة فيديو', 'GIF': 'صورة متحركة', 'Link preview': 'معاينة الرابط',
  'Location': 'موقع', 'Contact': 'جهة اتصال', 'Poll': 'استطلاع', 'Venue': 'مكان', 'Dice': 'نرد',
  'Dice roll': 'رمي النرد', 'Dart throw': 'رمي السهام', 'Basketball shot': 'تسديدة كرة السلة',
  'Football kick': 'تسديدة كرة القدم', 'Bowling throw': 'رمي البولينج', 'Slot machine': 'ماكينة الحظ', 'Rolling…': 'جارٍ الرمي…', 'Result unavailable': 'النتيجة غير متاحة',
  'Back to latest': 'العودة إلى الأحدث', 'Loading older messages…': 'جارٍ تحميل رسائل أقدم…',
  'Jump to latest': 'الانتقال إلى الأحدث', 'Emoji': 'الرموز التعبيرية', 'Attach a file': 'إرفاق ملف',
  'Search emoji': 'ابحث عن رمز', 'Emoji categories': 'فئات الرموز',
  'Recent': 'الأحدث', 'Faces': 'الوجوه', 'Hands and hearts': 'الأيدي والقلوب',
  'Things': 'الأشياء', 'No emoji found': 'لا توجد رموز مطابقة', 'Skin tone': 'لون البشرة',
  'Default': 'افتراضي', 'Light': 'فاتح', 'Light medium': 'فاتح متوسط',
  'Medium': 'متوسط', 'Medium dark': 'متوسط غامق', 'Dark': 'غامق',
  'Folders': 'المجلدات', 'Expand folders': 'توسيع المجلدات', 'Collapse folders': 'طيّ المجلدات',
  'Record a voice message': 'تسجيل رسالة صوتية', 'Cancel recording': 'إلغاء التسجيل',
  'The level cannot be read': 'لا يمكن قراءة المستوى',
  'Send the voice message': 'إرسال الرسالة الصوتية',
  'Attach': 'إرفاق',
  'Attach a photo, file or music (Ctrl+V pastes a screenshot)': 'أرفق صورة أو ملفًا أو موسيقى (Ctrl+V للصق لقطة شاشة)',
  'Photo or video': 'صورة أو فيديو', 'Music': 'موسيقى',
  'Caption (optional)': 'تعليق (اختياري)', 'Add file': 'إضافة ملف',
  'Replace file': 'استبدال الملف', 'Remove file': 'إزالة الملف',
  'No file selected': 'لم يُحدد ملف', 'Choose a file to review it before sending.': 'اختر ملفًا لمراجعته قبل الإرسال.',
  'Review attachment': 'مراجعة المرفق', 'Send to': 'إرسال إلى', 'Caption': 'التعليق',
  'Preparing file…': 'جارٍ تجهيز الملف…', 'Uploading file…': 'جارٍ رفع الملف…',
  'Preparing the file on this device uses disk space. Close to cancel without sending.': 'يستخدم تجهيز الملف على هذا الجهاز مساحة تخزين. أغلق النافذة للإلغاء دون إرسال الملف.',
  'Send audio': 'إرسال الصوت', 'Review audio': 'مراجعة الصوت',
  'Preparing audio…': 'جارٍ تجهيز الصوت…', 'Sending audio…': 'جارٍ إرسال الصوت…',
  'Uploading audio…': 'جارٍ رفع الصوت…',
  'Confirming send…': 'جارٍ تأكيد الإرسال…',
  'Send file': 'إرسال الملف', 'Sending file…': 'جارٍ إرسال الملف…',
  'Uno couldn’t confirm attachment cleanup. Quitting Uno clears its temporary file.': 'تعذّر تأكيد تنظيف المرفق. يؤدي إغلاق أونو إلى حذف ملفه المؤقت.',
  'This file is too large for Uno.': 'حجم هذا الملف يتجاوز الحد الذي يدعمه أونو.',
  'Large attachments are sent as files.': 'تُرسل المرفقات الكبيرة كملفات.',
  'Checking the Telegram upload limit…': 'جارٍ التحقق من حد الرفع في تيليجرام…',
  'Could not verify Telegram’s upload limit. The file wasn’t sent.': 'تعذّر التحقق من حد الرفع في تيليجرام. لم يُرسل الملف.',
  'Uno couldn’t prepare this file. It wasn’t sent. Check available space and try again.': 'تعذّر تجهيز الملف. لم يُرسل. تحقق من المساحة المتوفرة وحاول مجددًا.',
  'Telegram asks you to wait {seconds} seconds before trying again. The file wasn’t sent.': 'يطلب تيليجرام الانتظار {seconds} ثانية قبل المحاولة مجددًا. لم يُرسل الملف.',
  'This file exceeds this account’s limit of {size}. It wasn’t sent.': 'يتجاوز الملف حد هذا الحساب البالغ {size}. لم يُرسل الملف.',
  'Uno sends files up to 64 MiB.': 'يتيح Uno إرسال ملفات يصل حجمها إلى 64 ميبيبايت.',
  'Could not confirm the result. Check the chat before trying again.': 'تعذّر تأكيد النتيجة. تحقّق من المحادثة قبل المحاولة مرة أخرى.',
  'Could not confirm the upload. Check the chat before trying again.': 'تعذّر تأكيد الإرسال. تحقّق من المحادثة قبل المحاولة مرة أخرى.',
  'Could not confirm the upload ({code}). Check the chat before trying again.': 'تعذّر تأكيد الإرسال ({code}). تحقّق من المحادثة قبل المحاولة مرة أخرى.',
  'Uno is busy. The file wasn’t sent. Try again in a moment.': 'Uno مشغول. لم يُرسَل الملف. حاول مجددًا بعد قليل.',
  'Uno isn’t connected to Telegram. The file wasn’t sent.': 'Uno غير متصل بتيليجرام. لم يُرسَل الملف.',
  'Uno couldn’t finish uploading this file. It wasn’t sent to the chat.': 'تعذّر على Uno إكمال رفع هذا الملف. لم يُرسَل إلى المحادثة.',
  'Uno couldn’t read this file. Select it again.': 'تعذّر على Uno قراءة هذا الملف. اختره مجددًا.',
  'The conversation changed. Select the file again.': 'تغيّرت المحادثة. اختر الملف مرة أخرى.',
  'The conversation changed. The recording was discarded.': 'تغيّرت المحادثة. تم تجاهل التسجيل.',
  'The conversation changed. The voice note was not sent.': 'تغيّرت المحادثة. لم تُرسل الرسالة الصوتية.',

  'Editing message': 'تعديل الرسالة', 'Cancel edit': 'إلغاء التعديل', 'Forward': 'إعادة توجيه',
  'Selected message actions': 'إجراءات الرسائل المحددة', 'Select message': 'تحديد الرسالة',
  '{count} selected': 'المحدد: {count}', 'Delete': 'حذف',
  'Delete {count} message(s) for you?': 'هل تريد حذف هذه الرسائل عندك؟ العدد: {count}',
  'Delete {count} message(s) for everyone?': 'هل تريد حذف هذه الرسائل عند الجميع؟ العدد: {count}',
  'Delete this message for everyone?': 'هل تريد حذف هذه الرسالة عند الجميع؟',
  'Delete this message for you only?': 'هل تريد حذف هذه الرسالة عندك فقط؟',
  'Copy': 'نسخ', 'Delete for me': 'حذف عندي', 'Delete for everyone': 'حذف عند الجميع',
  'Delete from this device': 'حذف من هذا الجهاز',
  'Remove this message from this device? It stays on your other devices.': 'هل تريد إزالة هذه الرسالة من هذا الجهاز؟ ستبقى على أجهزتك الأخرى.',
  'Removed from this device': 'أُزيلت من هذا الجهاز',
  // The message sheet asks the table for these two through a map, not through a
  // literal in a translate call, so neither the string guard nor a reader's eye
  // had caught that they were arriving in English.
  'Pin': 'تثبيت', 'Unpin': 'إلغاء التثبيت',
  'Cancel': 'إلغاء', 'Cancel reply': 'إلغاء الرد', 'Write a message': 'اكتب رسالة', 'Send (Enter)': 'إرسال (Enter)',
  'Message is too long': 'الرسالة طويلة جدًا',
  'Send message': 'إرسال الرسالة',
  'Send without sound': 'أرسل دون صوت',
  'Sending without sound': 'يُرسل دون صوت',
  /* Cached search filters. 'All' and 'Audio' are already in this table. */
  'Photos': 'صور', 'Videos': 'فيديوهات', 'Files': 'ملفات', 'Links': 'روابط',
  'Shared media': 'الوسائط المشتركة',
  'Close shared media': 'إغلاق الوسائط المشتركة',
  'Loaded in this chat': 'محمّلة في هذه المحادثة',
  'Unknown date': 'تاريخ غير معروف',
  'Show in chat': 'عرض في المحادثة',
  'No items from loaded messages.': 'لا توجد عناصر في الرسائل المحمّلة.',
  'Showing the newest 80 items from loaded messages.': 'تُعرض أحدث ٨٠ عنصرًا في الرسائل المحمّلة.',
  'Filter results by attachment': 'تصفية النتائج حسب المرفق',
  'Search results': 'نتائج البحث',
  'Searching cached messages…': 'جارٍ البحث في الرسائل المحفوظة…',
  'Could not search cached messages. Try again.': 'تعذّر البحث في الرسائل المحفوظة. حاول مجددًا.',
  'No cached message of that kind in these matches.': 'لا رسالة محفوظة من هذا النوع في هذه النتائج.',
  'Filtered from the newest cached matches only.': 'مُصفّاة من أحدث الرسائل المحفوظة فقط.',
  'Search every message you have cached': 'ابحث في كل الرسائل المحفوظة محليًا',
  /* Chat-row and header states. Every one of these is painted after boot, so
     applyLocale never sees it: it reaches Arabic only if t() is called AND the
     identical English sentence is a key in this table. */
  'You': 'أنت', 'you': 'أنت', 'them': 'طرف آخر',
  'Replying to {who}': 'ردّ على {who}',
  'No messages yet': 'لا رسائل بعد', 'Attachment': 'مرفق',
  'Story': 'قصة', 'Giveaway': 'سحب', 'Giveaway results': 'نتائج السحب', 'Invoice': 'فاتورة', 'Game': 'لعبة',
  'Paid media': 'وسائط مدفوعة', 'To-do list': 'قائمة مهام', 'Widget': 'أداة', 'Video stream': 'بث فيديو',
  'Draft': 'مسودة', 'Not sent': 'لم تُرسل', 'You were mentioned': 'تم ذكرك',
  'Marked as unread': 'معلَّم كغير مقروء',
  'online': 'متصل', 'offline': 'غير متصل',
  'last seen recently': 'آخر ظهور قريبًا',
  'last seen within a week': 'آخر ظهور خلال أسبوع',
  'last seen within a month': 'آخر ظهور خلال شهر',
  'last seen just now': 'آخر ظهور الآن',
  'last seen {n} min ago': 'آخر ظهور قبل {n} دقيقة',
  'last seen {n} h ago': 'آخر ظهور قبل {n} ساعة',
  'last seen': 'آخر ظهور',
  'typing…': 'يكتب…', 'several people are typing…': 'عدة أشخاص يكتبون…',
  'Your answer': 'إجابتك', 'Correct answer': 'الإجابة الصحيحة', 'Wrong answer': 'إجابة خاطئة',
  'Vote for': 'صوّت لـ', 'Retract your vote': 'اسحب صوتك', 'Quiz': 'اختبار',
  'Multiple answers': 'إجابات متعددة', 'Display only': 'للعرض فقط',
  'Partial results': 'نتائج جزئية', 'Public': 'علني', 'Anonymous': 'مجهول',
  'Closed': 'مغلق', 'votes': 'أصوات', '1 vote': 'صوت واحد',
  'recording a voice message…': 'يسجّل رسالة صوتية…',
  'sending a file…': 'يرسل ملفًا…', 'choosing a sticker…': 'يختار ملصقًا…',
  'Forward to which chat?': 'إلى أي محادثة تريد الإرسال؟',
  'Search cached messages in this chat': 'ابحث في رسائل هذه المحادثة المحفوظة',
  'Manage your Uno experience': 'خصّص تجربة Uno',
  'Settings sections': 'أقسام الإعدادات', 'Appearance': 'المظهر', 'Privacy': 'الخصوصية',
  'Account and device': 'الحساب والجهاز', 'Media Vault': 'خزنة الوسائط',
  'Media Vault metadata (optional)': 'بيانات خزنة الوسائط (اختياري)',
  'Updates and about': 'التحديثات وحول التطبيق', 'Updates': 'التحديثات',
  'Theme': 'المظهر', 'Colour scheme for the whole window.': 'ألوان النافذة كاملة.',
  'Uno was updated': 'تم تحديث Uno', 'Uno update available': 'يتوفر تحديث لـ Uno',
  'What’s new': 'ما الجديد', 'View update': 'عرض التحديث', 'Dismiss': 'تجاهل',
  'Check for updates': 'التحقق من التحديثات', 'Checking for Uno updates…': 'جارٍ التحقق من تحديثات Uno…',
  'Uno is up to date.': 'Uno محدّث.', 'Could not check for Uno updates.': 'تعذّر التحقق من تحديثات Uno.',
  'Read the release notes on GitHub.': 'اقرأ ملاحظات الإصدار على GitHub.',
  'Open release on GitHub': 'افتح الإصدار على GitHub',
  'Check once a day for new versions': 'التحقق مرة يوميًا من الإصدارات الجديدة',
  'Use Telegram default': 'استخدام إعداد تيليجرام الافتراضي',
  'Follow Last Seen rules': 'اتّباع قواعد آخر ظهور',
  'This app uses the Telegram API and is part of the Telegram ecosystem.': 'يستخدم هذا التطبيق واجهة تيليجرام وهو جزء من منظومته.',
  'deleted': 'محذوفة',
  'was:': 'كان:',
  'The other person deleted this message. Uno kept its own copy.': 'حذف الطرف الآخر هذه الرسالة، واحتفظ Uno بنسخته منها.',
  'What this message said before it was edited': 'ما كانت تقوله هذه الرسالة قبل تعديلها',
  
  'Look up movies and series by title. Uno sends your search title to TMDB only when you choose Search. Your Telegram messages and files are not sent.':
    'ابحث عن الأفلام والمسلسلات بالعنوان. لا يرسل Uno عنوان البحث إلى TMDB إلا عند اختيارك «بحث». ولا تُرسل رسائلك وملفاتك في تيليجرام.',
  'TMDB API key or Read Access Token': 'مفتاح TMDB أو رمز الوصول للقراءة',
  'Save': 'حفظ',
  'Remove': 'إزالة',
  'Open TMDB API settings': 'فتح إعدادات واجهة TMDB',
  'This product uses the TMDB API but is not endorsed or certified by TMDB.': 'يستخدم هذا المنتج واجهة TMDB، لكنه غير معتمد أو موثّق من TMDB.',
  'Made by': 'صُنع بواسطة',
  'Licensed': 'الرخصة',
  'Uno is not affiliated with Telegram. It uses the Telegram API and is part of the Telegram ecosystem. You need your own api_id from my.telegram.org to sign in.':
    'Uno غير تابع لتيليجرام. يستخدم واجهة تيليجرام وهو جزء من منظومته. تحتاج إلى api_id خاص بك من my.telegram.org لتسجيل الدخول.',
  'A paste holds the last failed upload and thumbnail, the last fifty warnings and errors, a short sample of your messages and the log. Links, file references and session strings are masked.': 'تحتوي نسخة التشخيص على آخر محاولة رفع فاشلة وآخر صورة مصغّرة فاشلة، وآخر خمسين تحذيرًا وخطأً، ومقتطف قصير من رسائلك، والسجل. تُحجب الروابط ومراجع الملفات ونصوص الجلسات.','Uno was away too long to replay what happened, so your chats were reloaded. Anything sent before that may not be here.': 'غاب Uno وقتًا طويلًا بحيث تعذّرت إعادة ما حدث، لذا أُعيد تحميل محادثاتك. قد لا يكون كل ما أُرسل قبل ذلك موجودًا هنا.','Also include the last 200 lines of the log. It can contain chat names and the text of recent messages.': 'أضف أيضًا آخر ٢٠٠ سطر من السجل. قد تحتوي على أسماء المحادثات ونص الرسائل الأخيرة.','A paste holds the last failed upload and thumbnail and the last fifty warnings and errors, and nothing else about your messages. Links, file references and session strings are masked.': 'تحتوي نسخة التشخيص على آخر محاولة رفع فاشلة وآخر صورة مصغّرة فاشلة وعلى آخر خمسين تحذيرًا وخطأً، ولا شيء غير ذلك عن رسائلك. تُحجب الروابط ومراجع الملفات ونصوص الجلسات.','Copied with the log, so the paste includes chat names and the text of recent messages.': 'نُسخت مع السجل، لذا تتضمن النسخة أسماء المحادثات ونص الرسائل الأخيرة.','Copied without the log, so the paste holds the failures and the kept warnings only.': 'نُسخت دون السجل، لذا تحتوي النسخة على الأعطال والتحذيرات المحفوظة فقط.','Signed out on this device. Telegram could not be told, so the session may still be listed on your account.': 'سُجّل الخروج على هذا الجهاز. تعذّر إبلاغ تيليجرام، لذا قد تظل الجلسة ظاهرة في حسابك.','Uno could not remove this profile’s saved sign-in, so signing in cannot start until it is gone. Retry here; do not restart or switch accounts first.': 'لم يتمكّن أونو من إزالة تسجيل الدخول المحفوظ لهذا الملف الشخصي، لذا لا يمكن بدء تسجيل الدخول قبل زواله. أعد المحاولة من هنا، ولا تعد التشغيل ولا تبدّل الحساب أولًا.','Signing in is blocked until the saved sign-in is removed. Use the retry above.': 'تسجيل الدخول موقوف حتى تُزال بيانات الدخول المحفوظة. استخدم زر إعادة المحاولة أعلاه.','Use the number your Telegram account is registered to, in international format.': 'استخدم الرقم المسجّل به حسابك في تيليجرام، بالصيغة الدولية.','This number has no Telegram account yet. Enter the name to use and Telegram will create one.': 'لا يوجد حساب تيليجرام لهذا الرقم بعد. أدخل الاسم الذي تريد استخدامه وسينشئ تيليجرام حسابًا.','Uno is not affiliated with Telegram. It uses the Telegram API and is part of the Telegram ecosystem.': 'أونو غير تابع لتيليجرام. يستخدم واجهة برمجة تيليجرام وهو جزء من منظومته.','Telegram gives every third-party client its own API credentials. Create them once and paste them here. They never leave this machine.': 'يمنح تيليجرام كل عميل خارجي بيانات اعتماد خاصة به. أنشئها مرة واحدة وألصقها هنا. ولا تغادر هذا الجهاز أبدًا.','Your account has two-step verification on. This is the password you set in Telegram under Settings, Privacy and Security. It is typed here and sent straight to Telegram.': 'التحقّق بخطوتين مفعّل في حسابك. هذه هي كلمة المرور التي ضبطتها في تيليجرام ضمن الإعدادات والخصوصية والأمان. تُكتب هنا وتُرسل إلى تيليجرام مباشرة.',
  'Privacy extras': 'خيارات الخصوصية الإضافية',
  "These go against Telegram's API terms. Section 1.4 of core.telegram.org/api/terms forbids interfering with basic functionality, and names hiding last seen and online status, tampering with read statuses (for example a ghost mode) and preventing typing statuses from being sent. Telegram can limit or ban an account that uses them. The switches below are off until you turn them on; the choice offered before each story asks every time instead, and says the same thing there. The risk is yours, not Uno's.":
    'هذه الخيارات تخالف شروط واجهة برمجة تيليجرام. تنص المادة 1.4 من core.telegram.org/api/terms على حظر التدخّل في الوظائف الأساسية، وتذكر صراحةً إخفاء آخر ظهور وحالة الاتصال، والتلاعب بحالة القراءة (ومن أمثلتها وضع الشبح)، ومنع إرسال حالة الكتابة. قد تحدّ تيليجرام من حساب يستخدمها أو تحظره. الخيارات أدناه متوقفة حتى تشغّلها بنفسك، أما الخيار الذي يُعرض قبل كل قصة فيسأل في كل مرة ويقول الشيء نفسه هناك. والمسؤولية عليك لا على Uno.',
  'Hide that I am online': 'إخفاء أنني متصل',
  'Uno tells Telegram you are offline and never says you are online. It cannot stop Telegram showing you as online for a while after other activity, sending a message in particular.':
    'يخبر Uno تيليجرام أنك غير متصل، ولا يقول إنك متصل أبدًا. لكنه لا يمنع تيليجرام من إظهارك متصلًا لفترة قصيرة بعد نشاط آخر، وإرسال رسالة على وجه الخصوص.',
  'Hide that I read messages': 'إخفاء أنني قرأت الرسائل',
  'Uno does not tell Telegram a chat was read. The chat shows as read here only: it stays unread on your other devices and for the other person, and they may still guess you saw it from what you do next.':
    'لا يخبر Uno تيليجرام بأن المحادثة قُرئت. تظهر المحادثة مقروءة هنا فقط: تبقى غير مقروءة على أجهزتك الأخرى وعند الطرف الآخر، وقد يستنتج من تصرّفك التالي أنك رأيتها.',
  'Keep messages the other person deletes': 'الاحتفاظ بالرسائل التي يحذفها الطرف الآخر',
  "Uno keeps its own copy and shows the message marked as deleted, with any media it had already downloaded. This is local: the other person still sees it gone, and messages with a self-destruct timer are never kept, because the timer is their choice and Telegram's terms name defeating it.":
    'يحتفظ Uno بنسخة عنده ويعرض الرسالة موسومة كمحذوفة، مع أي وسائط كان قد نزّلها. هذا محلي فقط: الطرف الآخر يراها محذوفة كما هي، والرسائل ذات مؤقّت التدمير الذاتي لا تُحفظ أبدًا، لأن المؤقّت اختياره هو، وشروط تيليجرام تذكر صراحةً إبطاله.',
  'Premium look, on this device only': 'مظهر بريميوم، على هذا الجهاز فقط',
  "Draws a decorative badge on this device only. Nothing is sent to Telegram. This does not change your Telegram subscription, upload limits, download speed, or access to Premium media and stickers. Section 1.4 of Telegram's API terms (core.telegram.org/api/terms) forbids presenting a client as premium, so this stays a local look and nothing more.":
    'يعرض شارة للزينة على هذا الجهاز فقط. لا يُرسل شيء إلى تيليجرام. لا يغيّر هذا اشتراكك في تيليجرام أو حدود الرفع أو سرعة التنزيل أو إمكانية الوصول إلى وسائط وملصقات بريميوم. المادة 1.4 من شروط واجهة برمجة تيليجرام (core.telegram.org/api/terms) تحظر تقديم البرنامج كأنه بريميوم، لذا يبقى هذا مظهرًا محليًا لا أكثر.',
  'Keep the text an edit replaced': 'الاحتفاظ بالنص الذي استبدله التعديل',
  'When a message is edited, the wording before the edit stays readable. Only the last version is kept, and only on this device.':
    'عند تعديل رسالة، يبقى نصّها السابق مقروءًا. تُحفظ النسخة الأخيرة فقط، وعلى هذا الجهاز فقط.',
  'Hide that I am typing': 'إخفاء أنني أكتب',
  'Uno does not send the typing action. Nothing else about sending changes.':
    'لا يرسل Uno حالة الكتابة. ولا يتغيّر أي شيء آخر في الإرسال.',
  'Start Uno when you sign in to this computer.': 'تشغيل Uno عند تسجيل الدخول إلى هذا الحاسوب.',
  "Signs out on this device and clears this profile's cached chats and media. It does not delete Telegram messages or files you saved separately.": 'يسجّل خروجك من هذا الجهاز ويمسح المحادثات والوسائط المخزّنة محليًا لهذا الحساب. لا يحذف رسائل تيليجرام أو الملفات التي حفظتها بشكل منفصل.',
  "Sign out and clear this profile's cached chats and media on this device? Telegram messages and files you saved separately will not be deleted.": 'هل تريد تسجيل الخروج ومسح المحادثات والوسائط المخزّنة محليًا لهذا الحساب على هذا الجهاز؟ لن تُحذف رسائل تيليجرام أو الملفات التي حفظتها بشكل منفصل.',
  'Exact read time': 'وقت القراءة الدقيق',
  'Telegram account setting. Apply your Last Seen rules to exact read times in private chats. Read receipts and typing are unchanged.': 'إعداد في حساب تيليجرام. يطبّق قواعد آخر ظهور على أوقات القراءة الدقيقة في المحادثات الخاصة. إشعارات القراءة والكتابة لا تتغيّر.',
  'Settings changed. Reopen this panel.': 'تغيّرت الإعدادات. أعد فتح هذه اللوحة.',
  'Active sessions': 'الجلسات النشطة',
  'Signed-in devices on this Telegram account. Ending a session signs that device out; the device you are using is marked and ends through Sign out instead.': 'الأجهزة المسجّلة الدخول في حساب تيليجرام هذا. إنهاء الجلسة يسجّل خروج ذلك الجهاز؛ الجهاز الذي تستخدمه مُعلَّم وتُنهى جلسته من «تسجيل الخروج».',
  'Refresh': 'تحديث',
  'Reading active sessions from Telegram…': 'جارٍ قراءة الجلسات النشطة من تيليجرام…',
  'Sign in to see your active sessions.': 'سجّل الدخول لرؤية جلساتك النشطة.',
  'No active sessions were reported.': 'لم يتم الإبلاغ عن أي جلسات نشطة.',
  'Could not load active sessions.': 'تعذّر تحميل الجلسات النشطة.',
  'This device': 'هذا الجهاز',
  'Device': 'جهاز', 'Last active': 'آخر نشاط', 'Signed in': 'سُجّل الدخول',
  'End session': 'إنهاء الجلسة',
  'Confirm sign-out for this device': 'تأكيد تسجيل خروج هذا الجهاز',
  'Ending the session on Telegram…': 'جارٍ إنهاء الجلسة على تيليجرام…',
  'Session ended.': 'أُنهيت الجلسة.',
  'Could not confirm whether the session ended.': 'تعذّر التأكد من إنهاء الجلسة.',
  'Could not end that session.': 'تعذّر إنهاء تلك الجلسة.',

  'Daily check off. The button still works.': 'التحقق اليومي متوقف. الزر ما زال يعمل.',
  'Applies when you click Download video in a chat. Nothing downloads in the background.': 'ينطبق عند النقر على «تنزيل الفيديو» في محادثة. لا يُنزَّل شيء في الخلفية.',
  'Always ask where to save': 'اسألني دائمًا عن مكان الحفظ',
  'Off saves videos to the folder below. On opens the Windows file picker each time.': 'عند الإيقاف تُحفظ المقاطع في المجلد أدناه. وعند التفعيل تظهر نافذة اختيار الملف في ويندوز كل مرة.',
  'Download folder': 'مجلد التنزيلات', 'Choose folder': 'اختر مجلدًا', 'Use default': 'استخدم المجلد الافتراضي',
  'Downloads / Telegram Desktop': 'التنزيلات / Telegram Desktop', 'Custom folder': 'مجلد مخصص',
  'This video already has a file in the download folder. Uno did not replace it.': 'يوجد ملف لهذا الفيديو في مجلد التنزيل. لم يستبدله Uno.',
  'Could not load the desktop download settings. Try reopening this section.': 'تعذّر تحميل إعدادات التنزيل. حاول إعادة فتح هذا القسم.',
  'Download folder settings are available in the Windows app.': 'إعدادات مجلد التنزيل متوفرة في تطبيق ويندوز.',
  'That download setting is not valid.': 'إعداد التنزيل هذا غير صالح.',
  'Choose an existing local folder without links.': 'اختر مجلدًا محليًا موجودًا وليس رابطًا.',
  'Quality': 'الجودة', 'Download season': 'تنزيل الموسم',
  'Reading the season…': 'جارٍ قراءة الموسم…',
  'to download': 'بحاجة إلى تنزيل', 'already saved': 'محفوظة مسبقًا',
  'not available': 'غير متاحة', 'Missing': 'الناقص',
  'Queue them': 'أضفها إلى قائمة التنزيل', 'queued': 'في قائمة التنزيل',
  'could not be queued': 'تعذّرت إضافتها',
  'Uno could not read this season.': 'تعذّر على Uno قراءة هذا الموسم.',
  'Uno could not queue this season.': 'تعذّر على Uno إضافة هذا الموسم إلى قائمة التنزيل.',
  'The quality changed. The season was priced again - check the new total.': 'تغيّرت الجودة. أُعيد حساب الموسم - تحقّق من الإجمالي الجديد.',
  'Uno could not save the download settings.': 'تعذّر على Uno حفظ إعدادات التنزيل.',
  'Uno could not use the download folder. Choose a local folder in Settings or turn on Always ask.': 'تعذّر على Uno استخدام مجلد التنزيل. اختر مجلدًا محليًا في الإعدادات أو فعّل خيار السؤال دائمًا.',
  'Uno could not identify this video format. Turn on Always ask to name the file.': 'تعذّر على Uno تحديد تنسيق الفيديو. فعّل خيار السؤال دائمًا لتسمية الملف.',
  'Wider message bubbles': 'فقاعات رسائل أعرض',
  'Streamer mode': 'وضع البثّ',
  'Show peer ID in profile': 'إظهار معرّف المحادثة في الملف',
  'Show the chat\'s numeric Telegram ID at the bottom of its profile on this device. Useful when reporting a bug; off by default.':
    'إظهار المعرّف الرقمي للمحادثة على تيليجرام أسفل ملفها على هذا الجهاز. مفيد عند الإبلاغ عن خطأ؛ معطّل افتراضيًا.',
  'Peer ID': 'معرّف المحادثة',
  'Blur selected names, numbers and avatars on this device. Messages stay readable, so check your screen before sharing. Nothing changes on Telegram.':
    'تمويه أسماء وأرقام وصور رمزية مختارة على هذا الجهاز. تبقى الرسائل مقروءة، لذا افحص شاشتك قبل المشاركة. لا يتغيّر شيء على تيليجرام.',
  'Give long messages more room on this device. Off by default; turn it on and it stays on here.': 'اعرض الرسائل الطويلة بمساحة أوسع على هذا الجهاز. غير مفعّل افتراضيًا؛ فعّله ليبقى مفعّلًا هنا.',
  'Telegram Dark': 'تيليجرام داكن', 'Telegram Light': 'تيليجرام فاتح', 'Graphite': 'جرافيت',
  'Parchment': 'ورق دافئ', 'Tideline': 'أزرق البحر', 'Fern': 'أخضر السرخس',
  'Uno Mint': 'نعناع أونو', 'Cinema': 'سينما',
  'Language': 'اللغة', 'The language of the interface. Changing it reloads the window.': 'لغة الواجهة. تغييرها يعيد تحميل النافذة.',
  'Message font': 'خط الرسائل',
  'Typeface for message bubbles on this device only. Code keeps its monospace face.': 'شكل حروف فقاعات الرسائل على هذا الجهاز فقط. تبقى الشيفرة بخطها الثابت.',
  'System': 'النظام', 'Monospace': 'خط ثابت',
  'Message text size': 'حجم نص الرسائل',
  'Size of message text on this device only.': 'حجم نص الرسائل على هذا الجهاز فقط.',
  'Chat folder position': 'موضع مجلدات المحادثات',
  'Folder actions': 'إجراءات المجلد', 'Open folder': 'فتح المجلد',
  'Folder layout settings…': 'إعدادات موضع المجلدات…',
  'Show folders above the chat list or in the side rail on this device.': 'اعرض المجلدات فوق قائمة المحادثات أو في الشريط الجانبي على هذا الجهاز.',
  'Above chats': 'فوق المحادثات', 'Side rail': 'الشريط الجانبي',
  'Open at login': 'التشغيل عند الدخول', 'soon': 'قريبًا',
  'Sign out': 'تسجيل الخروج', 'Series': 'المسلسلات', 'Scan channel': 'فحص القناة', 'Downloads': 'التنزيلات',
  'Remove this download from the list?': 'إزالة هذا التنزيل من القائمة؟',
  'Nothing queued.': 'لا شيء في قائمة الانتظار.', 'Pause': 'إيقاف مؤقت', 'Resume': 'استئناف', 
  'Vault Studio': 'استوديو الخزنة', 'Original title': 'العنوان الأصلي', 'Season': 'الموسم', 'Film': 'فيلم',
  'Episode': 'الحلقة', 'Original quality': 'الجودة الأصلية',
  'queued': 'في الانتظار', 'running': 'جارٍ التنزيل', 'paused': 'متوقف مؤقتًا', 'done': 'تم', 'failed': 'فشل', 'canceled': 'أُلغي',
  'The download list could not be read.': 'تعذّرت قراءة قائمة التنزيلات.', 'That download could not be queued.': 'تعذّر إضافة هذا التنزيل إلى القائمة.',
  'The download action could not be confirmed.': 'تعذّر تأكيد إجراء التنزيل.', 'Downloading…': 'جارٍ التنزيل…', 'Download complete': 'اكتمل التنزيل',
  'Close the series view': 'إغلاق عرض المسلسلات', 'Close the photo': 'إغلاق الصورة',
  'Photo viewer': 'عارض الصور', 'Sticker viewer': 'عارض الملصقات', 'Close viewer': 'إغلاق العارض',
  'Open photo': 'فتح الصورة', 'Open sticker': 'فتح الملصق',
  'Loading full image…': 'جارٍ تحميل الصورة بالحجم الكامل…',
  'Full image unavailable': 'الصورة بالحجم الكامل غير متاحة',
  'Retry full image': 'إعادة محاولة تحميل الصورة الكاملة',
  // dynamic strings
  'Today': 'اليوم', 'Yesterday': 'أمس', 'Unread messages': 'رسائل غير مقروءة', 'Loading…': 'جارٍ التحميل…',
  'Any time': 'أي وقت', 'Last 7 days': 'آخر 7 أيام', 'Last 30 days': 'آخر 30 يومًا',
  'Unknown sender': 'مرسل غير معروف', 'No cached message matches those filters.': 'لا توجد رسالة مخزّنة تطابق هذه المرشّحات.',
  'From': 'من', 'User': 'مستخدم', 'Channel': 'قناة', 'Chat': 'محادثة',
  'Chat actions': 'إجراءات المحادثة',
  'Jump to the beginning': 'الانتقال إلى البداية',
  'Stopped at the oldest message loaded so far. Reload the chat to fetch older history.': 'توقّف عند أقدم رسالة محمّلة حتى الآن. أعد تحميل المحادثة لجلب السجل الأقدم.', 'Open chat': 'فتح المحادثة',
  'Mark as read': 'تحديد كمقروءة', 'Mark as unread': 'تحديد كغير مقروءة',
  'Archive chat': 'أرشفة المحادثة', 'Unarchive chat': 'إخراج المحادثة من الأرشيف',
  'Pin chat': 'تثبيت المحادثة', 'Unpin chat': 'إلغاء تثبيت المحادثة',
  'Mute notifications': 'كتم الإشعارات', 'Unmute notifications': 'إلغاء كتم الإشعارات',
  'Copy username': 'نسخ اسم المستخدم', 'View chat profile': 'عرض ملف المحادثة',
  'Clear history': 'مسح السجل', 'Delete chat': 'حذف المحادثة',
  'Leave group': 'مغادرة المجموعة', 'Leave channel': 'مغادرة القناة',
  'Muted': 'مكتومة', 'Unmuted': 'أُلغي الكتم',
  'History cleared.': 'تم مسح السجل.', 'Chat deleted.': 'تم حذف المحادثة.', 'Left the chat.': 'تمت مغادرة المحادثة.',
  'Clear the history of {name}?': 'هل تريد مسح سجل المحادثة {name}؟',
  'Delete the chat with {name}? This removes its history from your account.': 'هل تريد حذف المحادثة مع {name}؟ ستُزال سجلّاتها من حسابك.',
  'Leave {name}?': 'هل تريد مغادرة {name}؟',
  "Leave {name}? This also clears the chat's history and downloaded media from your account.": 'هل تريد مغادرة {name}؟ سيؤدي هذا أيضًا إلى مسح سجل المحادثة والوسائط المنزّلة من حسابك.',
  "Leave {name}? Uno will try to clear the channel's history and downloaded media from your account.": 'هل تريد مغادرة {name}؟ سيحاول أونو مسح سجل القناة والوسائط المنزّلة من حسابك.',
  "Leave {name}? Uno will try to clear the group's history and downloaded media from your account.": 'هل تريد مغادرة {name}؟ سيحاول أونو مسح سجل المجموعة والوسائط المنزّلة من حسابك.',
  'Chat updated, but the list did not refresh.': 'تم تحديث المحادثة، لكن لم يتم تحديث القائمة.',
  'Could not confirm the update. Check the chat list before trying again.': 'تعذّر تأكيد التحديث. تحقّق من قائمة المحادثات قبل المحاولة مجددًا.',
  'Telegram refused: this account has reached its limit of pinned chats.': 'رفض تيليجرام: وصل هذا الحساب إلى الحد الأقصى للمحادثات المثبّتة.',
  'Telegram refused: a chat with a person needs a message before it can be pinned.': 'رفض تيليجرام: تحتاج المحادثة مع شخص إلى رسالة واحدة على الأقل قبل تثبيتها.',
  'Telegram refused: you are no longer in that chat.': 'رفض تيليجرام: لم تعد عضوًا في تلك المحادثة.',
  'Telegram refused: that chat no longer exists.': 'رفض تيليجرام: تلك المحادثة لم تعد موجودة.',
  'Telegram refused: you need to be an admin in that chat to do this.': 'رفض تيليجرام: يجب أن تكون مشرفًا في تلك المحادثة لفعل ذلك.',
  'Telegram refused: you cannot change that chat.': 'رفض تيليجرام: لا يمكنك تغيير تلك المحادثة.',
  'Telegram refused to pin this chat.': 'رفض تيليجرام تثبيت هذه المحادثة.',
  'Telegram refused that change.': 'رفض تيليجرام هذا التغيير.',
  'Uno could not confirm that change. Check the chat list before trying again.': 'تعذّر على أونو تأكيد هذا التغيير. تحقّق من قائمة المحادثات قبل المحاولة مجددًا.',
  'Telegram asked to wait {seconds} seconds before trying this again.': 'طلب تيليجرام الانتظار {seconds} ثانية قبل المحاولة مجددًا.',
  'Telegram refused to unpin this chat.': 'رفض تيليجرام إلغاء تثبيت هذه المحادثة.',
  'Uno could not confirm whether the chat was pinned. Check the chat list before trying again.': 'تعذّر على أونو تأكيد ما إذا كانت المحادثة قد ثُبّتت. تحقّق من قائمة المحادثات قبل المحاولة مجددًا.',
  'Uno could not confirm whether the chat was unpinned. Check the chat list before trying again.': 'تعذّر على أونو تأكيد ما إذا كان تثبيت المحادثة قد أُلغي. تحقّق من قائمة المحادثات قبل المحاولة مجددًا.',
  'The chat could not be read, so nothing was changed. Try again.': 'تعذّرت قراءة المحادثة، لذلك لم يتغيّر شيء. حاول مرة أخرى.',
  'Deleted Account': 'حساب محذوف',
  'No chats here yet.': 'لا توجد محادثات هنا بعد.', 'Unnamed': 'بدون اسم',
  'No archived chats.': 'لا توجد محادثات مؤرشفة.',
  'No chats match this folder.': 'لا توجد محادثات تطابق هذا المجلد.',
  'Nothing unread.': 'لا توجد محادثات غير مقروءة.',
  'No groups here yet.': 'لا توجد مجموعات هنا بعد.',
  'No channels here yet.': 'لا توجد قنوات هنا بعد.',
  /* Polls, shared contacts and pins. */
  'your answer': 'جوابك', 'correct': 'صحيح', 'quiz': 'اختبار', 'closed': 'مغلق',
  'multiple answers': 'أجوبة متعددة', 'members only': 'لأعضاء القناة فقط', 'anonymous': 'مجهول',
  '{count} votes': '{count} صوت', 'Live location snapshot': 'لقطة من الموقع المباشر',
  'Results hidden until closed': 'النتائج مخفية حتى الإغلاق',
  /* Folder preview: the rules behind a Telegram folder, read back in words. */
  'Preview folder': 'معاينة المجلد', 'Close folder preview': 'إغلاق معاينة المجلد',
  'Contacts': 'جهات الاتصال', 'Non-contacts': 'غير جهات الاتصال', 'Bots': 'بوتات',
  'Only the chats Telegram puts in this folder': 'فقط المحادثات التي يضعها تيليجرام في هذا المجلد',
  'excluding': 'باستثناء', 'muted': 'المكتومة', 'read': 'المقروءة', 'archived': 'المؤرشفة',
  '1 chat Telegram adds by name': 'يضيف تيليجرام محادثة واحدة بالاسم',
  '1 chat now': 'محادثة واحدة الآن',
  '{count} chats Telegram adds by name': 'يضيف تيليجرام {count} محادثة بالاسم',
  '{count} chats now': '{count} محادثة الآن',
  'Nothing matches these rules yet.': 'لا شيء يطابق هذه القواعد بعد.',
  /* New messages from the chats you are not looking at. */
  'Notifications': 'الإشعارات', 'Close notifications': 'إغلاق الإشعارات',
  'Clear all': 'مسح الكل', 'No new notifications.': 'لا إشعارات جديدة.',
  '{count} new messages': '{count} رسالة جديدة',
  /* Clearing the tab you are reading. */
  'Mark all as read': 'تعليم الكل كمقروء',
  'Marking {done} of {total}': 'تعليم {done} من {total}',
  'Marked 1 chat as read.': 'تم تعليم محادثة واحدة كمقروءة.',
  'Marked {n} chats as read.': 'تم تعليم {n} محادثات كمقروءة.',
  'No unread chats in this tab.': 'لا محادثات غير مقروءة في هذا التبويب.',
  'Could not mark all chats as read.': 'تعذّر تعليم كل المحادثات كمقروءة.',
  /* An album is one post, and it says how many pieces it has. */
  '{count} photos': '{count} صور', '{count} in this album': '{count} في هذا الألبوم',
  'Showing cached messages. Use Reload history to try again.': 'تُعرض الرسائل المحفوظة. أعد تحميل المحادثة للمحاولة مجددًا.',
  'Nothing cached matches that.': 'لا شيء في الذاكرة المحلية يطابق ذلك.', 'No other chats yet.': 'لا توجد محادثات أخرى بعد.',
  'Telegram bot': 'بوت تيليجرام', 'Start': 'ابدأ', 'Starting bot…': 'جارٍ تشغيل البوت…',
  'Start sends this link’s parameter to the bot.': 'يرسل زر البدء مُعامِل هذا الرابط إلى البوت.',
  'Could not confirm Start. Open the original bot link to try again.': 'تعذّر تأكيد البدء. افتح رابط البوت الأصلي للمحاولة مجددًا.',
  'Start this bot to begin the conversation.': 'ابدأ البوت لفتح المحادثة.',
  'Sending the start command to this bot.': 'جارٍ إرسال أمر البدء إلى البوت.',
  'Start sent. Waiting for the bot to reply.': 'أُرسل أمر البدء. في انتظار رد البوت.',
  'Could not confirm Start. Reload the conversation before trying again.': 'تعذّر تأكيد البدء. أعد تحميل المحادثة قبل المحاولة مجددًا.',
  'Load older messages': 'تحميل الرسائل الأقدم',
  'No messages in this part of the history.': 'لا توجد رسائل في هذا الجزء من السجل.',
  'No messages cached yet. Scroll or press reload to fetch history.': 'لا توجد رسائل محفوظة بعد. مرّر للأعلى أو اضغط إعادة التحميل لجلب السجل.',
  'Could not load this chat.': 'تعذّر تحميل هذه المحادثة.',
  'Linked Telegram post': 'منشور تيليجرام مرتبط',
  'Could not open this Telegram post.': 'تعذّر فتح منشور تيليجرام هذا.',
  'The chat changed while opening this post. Try again.': 'تغيّرت المحادثة أثناء فتح هذا المنشور. حاول مجددًا.',
  'Attach a file or paste a screenshot (Ctrl+V)': 'أرفق ملفًا أو الصق لقطة شاشة (Ctrl+V)',
  'Paste one image at a time.': 'الصق صورة واحدة في كل مرة.',
  'Drop a file to review': 'أفلِت ملفًا لمراجعته',
  'Drop one file at a time.': 'أفلِت ملفًا واحدًا في كل مرة.',
  'No messages here yet.': 'لا توجد رسائل هنا بعد.',
  'Telegram did not answer.': 'لم يستجب تيليجرام.',
  'Telegram asked us to wait a moment.': 'طلب تيليجرام منّا الانتظار لحظة.',
  'Telegram is slow to answer.': 'تيليجرام بطيء في الرد.',
  'Telegram asked us to wait. Showing cached messages.': 'طلب تيليجرام منّا الانتظار. نعرض الرسائل المحفوظة.',
  'Telegram is slow to answer. Showing cached messages.': 'تيليجرام بطيء في الرد. نعرض الرسائل المحفوظة.',
  'You are not connected.': 'لا يوجد اتصال بالإنترنت.',
  'You are not connected. The unread messages will load when the connection returns.': 'لا يوجد اتصال بالإنترنت. ستُحمّل الرسائل غير المقروءة عند عودة الاتصال.',
  'Forwarded from': 'أُعيد التوجيه من', 'Forwarded message': 'رسالة مُعاد توجيهها',
  'Forwarded': 'تمت إعادة التوجيه', 'Edited': 'تم التعديل', 'Deleted': 'تم الحذف', 'Copied': 'تم النسخ',
  'This caption could not be cleared': 'لم نتمكن من إزالة التعليق',
  'Read': 'مقروءة', 'Sent': 'أُرسلت', 'edited': 'معدَّلة', 'Press to reveal': 'اضغط للكشف',
  'Picture in the release notes': 'صورة في ملاحظات الإصدار',
  'Opens in your browser': 'يُفتح في المتصفح',
  'Could not copy': 'تعذّر النسخ', 'Nothing to copy': 'لا شيء لنسخه', 'Select a message first': 'اختر رسالة أولًا',
  'Nothing to paste': 'لا شيء للصقه',
  'Actions': 'إجراءات', 'Could not copy the image.': 'تعذّر نسخ الصورة.',
  'This message is protected and cannot be copied.': 'هذه الرسالة محمية ولا يمكن نسخها.',
  // Awaiting the owner's review of the Arabic; the English stands until then.
  'One of these messages is protected and cannot be forwarded.': 'One of these messages is protected and cannot be forwarded.',
  // Proposed for the owner's review before it is written in Arabic; until then
  // an Arabic window sees the English sentence rather than an invented one.
  'One of these messages is protected and cannot be copied.': 'One of these messages is protected and cannot be copied.',
  'Could not check whether this message may be copied.': 'تعذّر التحقق مما إذا كان يمكن نسخ هذه الرسالة.', 'That photo cannot be opened here.': 'لا يمكن فتح هذه الصورة هنا.',
  'Open': 'فتح', 'Copy link': 'نسخ الرابط', 'Open in browser': 'فتح في المتصفح', 'Open in viewer': 'فتح في العارض', 'Copy image': 'نسخ الصورة',
  'Paste': 'لصق', 'Select all': 'تحديد الكل', 'Conversation': 'المحادثة', 'Cut': 'قطع',
  'That link cannot be opened.': 'لا يمكن فتح هذا الرابط.', 'Could not open that link.': 'تعذّر فتح هذا الرابط.',
  'Message buttons': 'أزرار الرسالة', 'Waiting for the bot…': 'بانتظار رد البوت…', 'The bot did not answer.': 'لم يستجب البوت.',
  'Not sent. Retry': 'لم تُرسل. أعد المحاولة', 'Add a reaction': 'إضافة تفاعل', 'Reply': 'رد',
  'Edit': 'تعديل', 'Select': 'تحديد', 'Copy text': 'نسخ النص',
  'Copy message link': 'نسخ رابط الرسالة',
  'view': 'مشاهدة', 'views': 'مشاهدة', 'comment': 'تعليق', 'comments': 'تعليق',
  'Message history': 'سجل الرسائل', 'Message actions': 'إجراءات الرسالة', 'Chat tools': 'أدوات المحادثة',
  // Message details. Proposed for the owner's review before it is written in
  // Arabic; the words the app already says - Sent, Edited, views, comments - are
  // reused rather than re-invented here.
  'Message details': 'تفاصيل الرسالة', 'Original post': 'المنشور الأصلي',
  'Forwards': 'إعادة التوجيه', 'Name': 'الاسم', 'Size': 'الحجم', 'Type': 'النوع',
  'Resolution': 'الأبعاد', 'Duration': 'المدة', 'Data centre': 'مركز البيانات',
  'Editing message · Enter to save, Esc to cancel': 'تعديل الرسالة · اضغط Enter للحفظ أو Esc للإلغاء',
  'Play audio': 'تشغيل الصوت', 'Play voice message': 'تشغيل الرسالة الصوتية', 'Voice message': 'رسالة صوتية',
  'Seek in the audio': 'التقديم داخل الصوت',
  'Pause': 'إيقاف مؤقت', 'Play': 'تشغيل', 'Playback speed': 'سرعة التشغيل',
  'Audio could not be played. Try again.': 'تعذّر تشغيل الصوت. حاول مجددًا.',
  'Audio ready. Press Play in the player.': 'الصوت جاهز. اضغط تشغيل في المشغّل.',
  'Play video': 'تشغيل الفيديو', 'Play video message': 'تشغيل رسالة الفيديو',
  'Mute': 'كتم الصوت', 'Unmute': 'إلغاء كتم الصوت',
  'Seek in the video': 'التقدّم داخل الفيديو',
  'Close player': 'إغلاق المشغّل', 'Fullscreen': 'ملء الشاشة', 'Exit fullscreen': 'الخروج من ملء الشاشة',
  'Volume': 'مستوى الصوت', 'Back 10 seconds': 'رجوع ١٠ ثوانٍ', 'Forward 10 seconds': 'تقدّم ١٠ ثوانٍ',
  'Preparing video…': 'جارٍ تجهيز الفيديو…', 'Video could not be played. Try again.': 'تعذّر تشغيل الفيديو. حاول مجددًا.',
  'Getting the video from Telegram. Large videos can take a while.': 'جارٍ جلب الفيديو من تيليجرام. قد تستغرق المقاطع الكبيرة وقتًا.',
  'Video ready. Press Play in the player.': 'الفيديو جاهز. اضغط تشغيل في المشغّل.',
  'This video format cannot be played in Uno.': 'لا يمكن تشغيل تنسيق هذا الفيديو في أونو.',
  'Buffering video…': 'جارٍ تخزين الفيديو مؤقتًا…',
  'Opening video player…': 'جارٍ فتح مشغّل الفيديو…',
  'Stop waiting': 'التوقف عن الانتظار', 'Stopped waiting. Press play to try again.': 'توقّف الانتظار. اضغط تشغيل للمحاولة مجددًا.',
  'Video player': 'مشغّل الفيديو', 'Pause video': 'إيقاف الفيديو مؤقتًا',
  'Another video is still being prepared. Try again shortly.': 'جارٍ تجهيز فيديو آخر. حاول مجددًا بعد قليل.',
};
const MONTH_LOCALE = { en: [], ar: ['ar-u-nu-latn'] };

// Read-only profile strings sit together rather than in the message actions.
Object.assign(AR, {
  'Resize chat list': 'تغيير عرض قائمة المحادثات', '{width} pixels': '{width} بكسل',
  'Theme': 'المظهر', 'Colour scheme for the whole window.': 'نظام الألوان للنافذة بأكملها.',
  'Language': 'اللغة', 'The language of the interface. Changing it reloads the window.': 'لغة الواجهة. تغييرها يعيد تحميل النافذة.',
  'Streamer mode': 'وضع البثّ', 'Wider message bubbles': 'فقاعات رسائل أعرض',
  'Show peer ID in profile': 'إظهار معرّف المحادثة في الملف الشخصي', 'Message font': 'خط الرسائل',
  'Typeface for message bubbles on this device only. Code keeps its monospace face.': 'شكل الحرف في فقاعات الرسائل على هذا الجهاز فقط. يحتفظ الكود بخطه الثابت العرض.',
  'Message text size': 'حجم نص الرسائل', 'Chat folder position': 'موضع مجلدات المحادثات',
  'Show folders above the chat list or in the side rail on this device.': 'إظهار المجلدات أعلى قائمة المحادثات أو في الشريط الجانبي على هذا الجهاز.',
  'A support report is on the Updates and about page, where you read it before copying it.': 'تقرير الدعم في صفحة التحديثات وحول التطبيق، حيث تقرأه قبل نسخه.',
  'Advanced': 'متقدّم', 'Build': 'البنية', 'Connection': 'الاتصال', 'Diagnostics': 'التشخيص',
  'The version, revision and platform you are running.': 'الإصدار والمراجعة والنظام الذي تشغّله.',
  'What Uno is doing with Telegram right now.': 'ما يفعله Uno مع تيليجرام الآن.',
  'Chats and peers kept in the local database.': 'المحادثات والأطراف المحفوظة في قاعدة البيانات المحلية.',
  'Could not read the diagnostics.': 'تعذّرت قراءة التشخيص.', 'Not reported': 'غير مُبلَّغ عنه',
  'unknown': 'غير معروف', '{chats} chats, {peers} peers': '{chats} محادثة، {peers} طرفًا',
  'Cached on this device': 'المخزّن على هذا الجهاز',
  'The chats in your list that Uno has a local copy of.': 'المحادثات في قائمتك التي يحتفظ Uno بنسخة محلية منها.',
  'Files Uno fetched for you, and how much room they take on this device.': 'ملفات نزّلها Uno لك، والمساحة التي تشغلها على هذا الجهاز.',
  'Storage': 'التخزين', 'Chats cached on this device': 'المحادثات المخزّنة على هذا الجهاز',
  'Files downloaded': 'الملفات المنزّلة', 'Counting…': 'جارٍ العد…', 'None yet': 'لا شيء بعد',
  'Could not read the download list.': 'تعذّرت قراءة قائمة التنزيلات.',
  '{n} files, {size}': '{n} ملفات، {size}', '{n} B': '{n} بايت', '{n} {unit}': '{n} {unit}',
  'Search settings': 'ابحث في الإعدادات',
  'No settings match that.': 'لا توجد إعدادات تطابق ذلك.',
  '{n} matched but has no public username, so it cannot be opened here.': '{n} تطابقت لكن ليس لها اسم مستخدم عام، لذا لا يمكن فتحها من هنا.',
  'My chats': 'محادثاتي', 'Public Telegram': 'تيليجرام العام',
  'Public search matches names and usernames, not the text of posts.': 'البحث العام يطابق الأسماء وأسماء المستخدمين، لا نصوص المنشورات.',
  'Type a name or @username to search Telegram’s public directory.': 'اكتب اسمًا أو @اسم_مستخدم للبحث في دليل تيليجرام العام.',
  'Searching Telegram…': 'جارٍ البحث في تيليجرام…',
  'Telegram asks you to wait {s}s before searching again.': 'يطلب تيليجرام الانتظار {s} ثانية قبل البحث مرة أخرى.',
  'Telegram is rate limiting this account. Try again shortly.': 'تيليجرام يحدّ من طلبات هذا الحساب. حاول بعد قليل.',
  'Could not search the public directory. Try again.': 'تعذّر البحث في الدليل العام. حاول مرة أخرى.',
  'Telegram did not answer the directory request. Try again in a moment.': 'لم يجب تيليجرام على طلب الدليل. حاول بعد قليل.',
  'Telegram refused the directory search.': 'رفض تيليجرام البحث في الدليل.',
  'Telegram could not look up that username.': 'تعذّر على تيليجرام البحث عن اسم المستخدم هذا.',
  'The directory search failed.': 'فشل البحث في الدليل.',
  'Telegram is asking you to wait before searching again.': 'يطلب تيليجرام الانتظار قبل البحث مرة أخرى.',
  'Telegram is not connected yet. Try again in a moment.': 'تيليجرام غير متصل بعد. حاول مرة أخرى بعد لحظة.',
  'The directory took too long to answer. Try again.': 'استغرق الدليل وقتًا طويلًا للإجابة. حاول مرة أخرى.',
  'Exact username': 'اسم المستخدم المطابق', 'Channels and groups': 'القنوات والمجموعات', 'People': 'الأشخاص',
  'Nothing matched that name.': 'لا شيء يطابق هذا الاسم.',
  '{n} in the public directory': '{n} في الدليل العام',
  'Showing the first {n} in the public directory': 'أول {n} في الدليل العام، ضيّق البحث لرؤية غيره.',
  '{n} more matched but has no public username, so it cannot be opened here.': '{n} أخرى تطابقت لكن ليس لها اسم مستخدم عام، لذا لا يمكن فتحها من هنا.',
  'In your chats': 'في محادثاتك', 'Not joined': 'غير منضم', '{n} members': '{n} عضوًا',
  'Scam': 'احتيال', 'Fake': 'مزيّف', 'Restricted': 'مقيّد',
  'That chat cannot be opened from here.': 'لا يمكن فتح تلك المحادثة من هنا.',
  'That username now belongs to a different chat. Search again to see it.': 'اسم المستخدم هذا أصبح لمحادثة أخرى. ابحث مرة أخرى لتراه.',
  'Chat profile': 'ملف المحادثة',
  'Telegram user': 'مستخدم تيليجرام', 'Telegram contact': 'جهة اتصال على تيليجرام',
  'Mutual contact': 'جهة اتصال مشتركة', 
  'Basic group': 'مجموعة أساسية', 'Supergroup': 'مجموعة فائقة', 'Telegram channel': 'قناة تيليجرام',
  'Your account': 'حسابك', 'Verified': 'موثّق', 'Deleted account': 'حساب محذوف',
  'Biography': 'النبذة', 'Description': 'الوصف',
  'Members': 'الأعضاء', 'Subscribers': 'المشتركون', 'Online now': 'متصلون الآن',
  'Loading profile details…': 'جارٍ تحميل تفاصيل الملف…',
  'Showing saved details. Live profile information is unavailable.': 'نعرض التفاصيل المحفوظة. معلومات الملف المباشرة غير متاحة.',
  'Profile gifts': 'هدايا الملف الشخصي',
  'Only gifts shown on the Telegram profile. Artwork is not displayed.': 'نعرض فقط الهدايا الظاهرة في ملف تيليجرام، من دون صورها.',
  'Loading profile gifts…': 'جارٍ تحميل هدايا الملف الشخصي…',
  'No gifts are shown on this profile.': 'لا تظهر هدايا في هذا الملف الشخصي.',
  'Profile gifts could not be loaded. Reopen this profile to try again.': 'تعذّر تحميل هدايا الملف الشخصي. أعد فتح الملف للمحاولة مجددًا.',
  /* Profile relationship actions: block, report, add to contacts. */
  'Block': 'حظر', 'Unblock': 'إلغاء الحظر', 'Add to contacts': 'إضافة إلى جهات الاتصال', 'Report': 'إبلاغ',
  'You have blocked this person.': 'لقد حظرت هذا الشخص.',
  'Block this person? They will not be able to message you or see your profile.': 'هل تريد حظر هذا الشخص؟ لن يتمكّن من مراسلتك أو رؤية ملفك الشخصي.',
  'Unblock this person?': 'هل تريد إلغاء حظر هذا الشخص؟',
  'Blocked': 'محظور', 'Unblocked': 'أُلغي الحظر', 'Contact added.': 'أُضيف إلى جهات الاتصال.',
  'Report sent.': 'أُرسل الإبلاغ.', 'First name': 'الاسم الأول', 'Last name': 'اسم العائلة',
  'Save contact': 'حفظ جهة الاتصال', 'Cancel': 'إلغاء', 'Reason': 'السبب',
  'Spam': 'إزعاج', 'Fake account': 'حساب مزيف', 'Violence': 'عنف', 'Child abuse': 'إساءة إلى الأطفال',
  'Pornography': 'مواد إباحية', 'Copyright': 'حقوق النشر', 'Illegal drugs': 'مخدرات غير مشروعة',
  'Personal details': 'بيانات شخصية', 'Other': 'أخرى', 'Comment (optional)': 'تعليق (اختياري)',
  'Send report': 'إرسال الإبلاغ',
  'Could not change the block. Reopen the profile to check.': 'تعذّر تغيير الحظر. أعد فتح الملف للتحقق.',
  'Could not add the contact. Reopen the profile to check.': 'تعذّرت إضافة جهة الاتصال. أعد فتح الملف للتحقق.',
  'Could not send the report. Try again.': 'تعذّر إرسال الإبلاغ. حاول مجددًا.',
  'Enter a name for the contact.': 'أدخل اسمًا لجهة الاتصال.',
  'Telegram gift': 'هدية تيليجرام', 'Collectible gift': 'هدية قابلة للاقتناء',
});

// Context menus for the chat header, photo viewer, and series episodes.
Object.assign(AR, {
  'Scheduled messages': 'الرسائل المجدولة', 'Refresh': 'تحديث',
  'Read only · Local time': 'للقراءة فقط · التوقيت المحلي',
  'Loading scheduled messages…': 'جارٍ تحميل الرسائل المجدولة…',
  'When online': 'عند الاتصال بالإنترنت', 'Processing video': 'جارٍ تجهيز الفيديو',
  'Repeats': 'متكررة',
  'Some scheduled messages could not be shown.': 'تعذّر عرض بعض الرسائل المجدولة.',
  'No scheduled messages in this chat.': 'لا توجد رسائل مجدولة في هذه المحادثة.',
  'Could not load scheduled messages. Try refreshing.': 'تعذّر تحميل الرسائل المجدولة. حاول التحديث.',
  'Copy chat name': 'نسخ اسم المحادثة', 'Save image': 'حفظ الصورة', 'Save sticker': 'حفظ الملصق',
  'Save video': 'حفظ الفيديو', 'Could not save the video.': 'تعذّر حفظ الفيديو.',
  'Could not save the image.': 'تعذّر حفظ الصورة.', 'Photo saved.': 'تم حفظ الصورة.', 'Sticker saved.': 'تم حفظ الملصق.',
  'Close sticker': 'إغلاق الملصق',
  'Download episode': 'تنزيل الحلقة', 'Copy episode name': 'نسخ اسم الحلقة', 'Episode actions': 'إجراءات الحلقة',
  'Viewer actions': 'إجراءات العارض',
  'Previous photo': 'الصورة السابقة', 'Next photo': 'الصورة التالية',
  'Previous sticker': 'الملصق السابق', 'Next sticker': 'الملصق التالي',
  'Photo {n} of {total}': 'الصورة {n} من {total}', 'Sticker {n} of {total}': 'الملصق {n} من {total}',
});

// The strings the page asks for but the table above never answered: an Arabic
// reader was shown these in English, in a menu title, a hover fact or a toast.
// test/ui/arabic-strings.js holds the list closed - a new t() with no entry here
// fails it, which is how these were found rather than by noticing one at a time.
Object.assign(AR, {
  'Archive all chats': 'أرشفة كل المحادثات', 'Unarchive all': 'إخراج الكل من الأرشيف',
  'Archive 1 chat?': 'هل تريد أرشفة محادثة واحدة؟', 'Unarchive 1 chat?': 'هل تريد إخراج محادثة واحدة من الأرشيف؟',
  'Archive all {n} chats?': 'هل تريد أرشفة كل المحادثات ({n})؟',
  'Unarchive all {n} chats?': 'هل تريد إخراج كل المحادثات من الأرشيف ({n})؟',
  'Archived 1 chat.': 'أُرشفت محادثة واحدة.', 'Archived {n} chats.': 'أُرشفت {n} محادثة.',
  'Unarchived 1 chat.': 'أُخرجت محادثة واحدة من الأرشيف.', 'Unarchived {n} chats.': 'أُخرجت {n} محادثة من الأرشيف.',
  'Could not archive all chats.': 'تعذّرت أرشفة كل المحادثات.',
  'Could not archive all chats. {n} moved.': 'تعذّرت أرشفة كل المحادثات. نُقلت {n}.',
  'Could not unarchive all chats. {n} moved.': 'تعذّر إخراج كل المحادثات من الأرشيف. نُقلت {n}.',
  'Could not unarchive all chats.': 'تعذّر إخراج كل المحادثات من الأرشيف.',
  'Nothing to archive.': 'لا شيء لأرشفته.', 'Nothing to unarchive.': 'لا شيء لإخراجه من الأرشيف.',
  'Moving {done} of {total}': 'جارٍ نقل {done} من {total}',
  'React': 'تفاعل', 'Remove your reaction': 'أزل تفاعلك', 'Paid reaction': 'تفاعل مدفوع',
  'Pinned message': 'رسالة مثبّتة', 'Pinned media': 'وسائط مثبّتة', 'Pinned attachment': 'مرفق مثبّت',
  'Members': 'الأعضاء', 'Loading members…': 'جارٍ تحميل الأعضاء…',
  'Nobody is listed here.': 'لا أحد مُدرج هنا.',
  'Could not load the member list.': 'تعذّر تحميل قائمة الأعضاء.',
  'Owner': 'المالك', 'Admin': 'مشرف', 'Bot': 'بوت',
  'Deleted account': 'حساب محذوف',
  '{shown} of {total} shown': 'المعروض {shown} من {total}',
  '{total} members': 'الأعضاء: {total}',
  'Join requests': 'طلبات الانضمام',
  'Loading join requests…': 'جارٍ تحميل طلبات الانضمام…',
  'Nobody is waiting to join.': 'لا أحد ينتظر الانضمام.',
  '{n} waiting': 'بانتظار الموافقة: {n}',
  'Asked {when}': 'طُلب {when}',
  'Approve': 'موافقة', 'Decline': 'رفض',
  'Approving…': 'جارٍ الموافقة…', 'Declining…': 'جارٍ الرفض…',
  'Only an admin of this channel can see who is waiting.': 'لا يرى المنتظرين إلا مشرف هذه القناة.',
  "That channel's join requests are not available.": 'طلبات الانضمام لهذه القناة غير متاحة.',
  'Uno could not verify the complete join-request list. Try again.': 'تعذّر على أونو التحقّق من قائمة طلبات الانضمام كاملة. حاول مرة أخرى.',
  'This account is not the one that asked.': 'هذا ليس الحساب الذي طلب.',
  'Could not load the join requests.': 'تعذّر تحميل طلبات الانضمام.',
  'That request is no longer waiting.': 'ذلك الطلب لم يعد قيد الانتظار.',
  'Only an admin of this channel can decide who joins.': 'لا يقرّر من ينضم إلا مشرف هذه القناة.',
  'Uno could not send that decision.': 'تعذّر على أونو إرسال ذلك القرار.',
  'This request cannot be decided yet.': 'لا يمكن البتّ في هذا الطلب بعد.',
  'No unread': 'لا شيء غير مقروء', 'Not muted': 'غير مكتومة', '{count} unread': 'غير مقروء: {count}',
  'Could not vote': 'تعذّر التصويت.',
  'Could not remove that notification from Windows.': 'تعذّر إزالة ذلك الإشعار من ويندوز.',
  'That message is further back than this build can scroll. Open the chat and scroll up.': 'تلك الرسالة أبعد مما يستطيع هذا الإصدار التمرير إليه. افتح المحادثة ومرّر لأعلى.',
  'Stories': 'القصص', 'Active stories': 'القصص النشطة',
  'View as a ghost?': 'العرض كشبح؟',
  'Your choice applies to all stories from this author in this viewer until you close it.':
    'ينطبق اختيارك على كل قصص هذا الناشر في هذا العارض حتى تغلقه.',
  'In ghost mode, Uno will not send a view receipt or count a view for any story in this viewer, the same way it hides read receipts for messages. Uno still downloads each story from Telegram to show it. If you react or reply to a story, Telegram can still mark it as viewed.':
    'في وضع الشبح، لن يرسل أونو إشعار مشاهدة ولن يحتسب مشاهدة لأي قصة في هذا العارض، بالطريقة نفسها التي يخفي بها إشعارات قراءة الرسائل. لا يزال أونو ينزّل كل قصة من تيليجرام لعرضها. إذا تفاعلت مع قصة أو ردّدت عليها، فقد يظل تيليجرام قادرًا على اعتبارها مشاهدة.',
  'Read receipts are already hidden in Privacy extras, so neither choice sends one. The difference here is only whether each story\'s view is counted.':
    'إشعارات القراءة مخفية بالفعل في الإضافات، لذا لن يرسل أي من الخيارين إشعارًا. الفرق هنا فقط في احتساب مشاهدة كل قصة من عدمه.',
  "This goes against Telegram's API terms: Telegram can limit or ban an account that hides read status, and the risk is yours.":
    'هذا يخالف شروط واجهة تيليجرام: قد يقيّد تيليجرام الحساب أو يحظره إذا أخفى حالة القراءة، والخطورة عليك.',
  'View normally': 'عرض عادي', 'View as ghost': 'العرض كشبح',
  'Close story': 'إغلاق القصة', 'Previous story': 'القصة السابقة', 'Next story': 'القصة التالية',
  'Loading story…': 'جارٍ تحميل القصة…', 'Mute': 'كتم الصوت', 'Unmute': 'إلغاء كتم الصوت',
  'Resume': 'استئناف', 'Pause': 'إيقاف مؤقت',
  'Uno did not send a view receipt.': 'لم يرسل أونو إشعار مشاهدة.',
  'This story is no longer available.': 'لم تعد هذه القصة متاحة.',
  'Could not show this story.': 'تعذّر عرض هذه القصة.',
  'This story has no media to show.': 'لا تحتوي هذه القصة على وسائط لعرضها.',
  'This story has expired.': 'انتهت صلاحية هذه القصة.',
  'Stories are unavailable right now.': 'القصص غير متاحة الآن.',
  'Connect to Telegram before opening stories.': 'اتصل بتليجرام قبل فتح القصص.',
  'This story list changed. Try again.': 'تغيّرت قائمة القصص. حاول مجددًا.',
  'Telegram did not confirm the story view.': 'لم يؤكّد تيليجرام مشاهدة القصة.',
  'That story is not available.': 'تلك القصة غير متاحة.',
  '{name}: {count} unread stories': '{name}: {count} قصة غير مقروءة',
  '{name}: no unread stories': '{name}: لا قصص غير مقروءة',
  '{count} stories': '{count} قصة',
  '1 story': 'قصة واحدة',
  'Story {n} of {total}': 'القصة {n} من {total}',
  'Telegram asks you to wait {seconds} seconds.': 'يطلب تيليجرام الانتظار {seconds} ثانية.',
  'TMDB title': 'عنوان TMDB',
  'Media type': 'نوع العمل',
  'TV series': 'مسلسل',
  'Search TMDB': 'ابحث في TMDB',
  'Search sends this title to TMDB.': 'يرسل البحث هذا العنوان إلى TMDB.',
  'Looking up titles…': 'جارٍ البحث عن العناوين…',
  'Choose the match to save it to the Vault.': 'اختر المطابقة لحفظها في الخزنة.',
  'No matches. Try a different title or media type.': 'لا نتائج. جرّب عنوانًا أو نوع عمل آخر.',
  'Could not search TMDB.': 'تعذّر البحث في TMDB.',
  'Could not save this match.': 'تعذّر حفظ هذه المطابقة.',
  'Enter a TMDB API key or Read Access Token.': 'أدخل مفتاح واجهة TMDB أو رمز الوصول للقراءة.',
  'Could not update the TMDB setting.': 'تعذّر تحديث إعداد TMDB.',
  'That download could not be queued.': 'تعذّر وضع هذا التنزيل في قائمة الانتظار.',
  'You can try again now.': 'يمكنك المحاولة الآن مجددًا.',
  'Saving to your Telegram account…': 'جارٍ الحفظ في حسابك على تيليجرام…',
});

function pickLang() {
  let saved = '';
  try { saved = localStorage.getItem(profileKey('uno-lang')) || ''; } catch (e) { /* ignore */ }
  if (LANGS[saved]) return saved;
  return /^ar\b/i.test(navigator.language || '') ? 'ar' : 'en';
}
let LANG = pickLang();
function t(en) { return LANG === 'ar' && AR[en] ? AR[en] : en; }
function dateLocale() { return MONTH_LOCALE[LANG]; }

// applyLocale translates what is already in the document and sets the
// direction. Text is matched after collapsing whitespace.
function applyLocale() {
  const root = document.documentElement;
  root.lang = LANG;
  root.dir = LANG === 'ar' ? 'rtl' : 'ltr';
  if (LANG === 'en') return;
  const norm = (x) => x.replace(/\s+/g, ' ').trim();
  const table = {};
  Object.keys(AR).forEach((k) => { table[norm(k)] = AR[k]; });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach((n) => {
    const p = n.parentElement;
    if (!p || /^(SCRIPT|STYLE)$/.test(p.tagName)) return;
    const key = norm(n.nodeValue);
    if (key && table[key]) n.nodeValue = n.nodeValue.replace(n.nodeValue.trim(), table[key]);
  });
  document.querySelectorAll('[title],[placeholder],[aria-label]').forEach((el) => {
    ['title', 'placeholder', 'aria-label'].forEach((a) => {
      const v = el.getAttribute(a);
      if (v && table[norm(v)]) el.setAttribute(a, table[norm(v)]);
    });
  });
}


// The packaged app has no server: the shell owns a webview and a pipe to the
// core. When that bridge exists, requests go through it; otherwise the same
// code runs against the standalone HTTP mode used in development and tests.
// The shell puts its bridge token in the query string; every message echoes it
// back so the shell can tell the page apart from anything else in the webview.
const BRIDGE_TOKEN = new URLSearchParams(location.search).get('t') || '';

// A request named the way a person would look it up: the route, and for a
// media fetch the chat and the message, so a log line identifies the preview.
function describeRequest(path) {
  try {
    const url = new URL(path, location.origin);
    const peer = url.searchParams.get('peer');
    const id = url.searchParams.get('id');
    const thumb = url.searchParams.get('thumb') === '1' ? ' thumbnail' : '';
    return peer && id ? `${url.pathname} ${peer}/${id}${thumb}` : url.pathname;
  } catch (err) {
    return path;
  }
}

const bridge = {
  seq: (globalThis.crypto?.getRandomValues(new Uint32Array(1))[0] || 0) * 1000000,
  pending: new Map(),
  request(path, method, body, onUploadProgress, deadlineMs = 0) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const scope = path.startsWith('/api/') && path !== '/api/accounts/bootstrap'
        ? accountView.snapshot?.scope || '' : '';
      const entry = { resolve, reject, scope, path, onUploadProgress, timer: 0 };
      this.pending.set(id, entry);
      if (deadlineMs > 0) {
        // A request with no reply used to wait for ever, and a preview that
        // waited for ever looked like a picture that was still loading. The
        // deadline turns that into the failure state the card already has.
        entry.timer = setTimeout(() => {
          if (this.pending.get(id) !== entry) return;
          this.pending.delete(id);
          console.warn(`uno: ${describeRequest(path)} did not answer within ${Math.round(deadlineMs / 1000)}s`);
          reject(requestError(`That request did not answer within ${Math.round(deadlineMs / 1000)} seconds.`, null, 504));
        }, deadlineMs);
      }
      try {
        window.ipc.postMessage(JSON.stringify({ id, path, method, account_scope: scope, body, token: BRIDGE_TOKEN }));
      } catch (err) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(new Error('the app shell is not reachable'));
      }
    });
  },
};

function useBridge() {
  return typeof window.ipc !== 'undefined' && window.ipc && typeof window.ipc.postMessage === 'function';
}

window.__unoReply = (id, status, body, scope = '') => {
  const pending = bridge.pending.get(id);
  if (!pending) return;
  if (pending.scope !== scope) {
    // A reply that belongs to another account session is ignored, never fatal.
    // The request keeps waiting for its own answer: rejecting here threw the
    // genuine reply away with the stale one and left the window waiting for a
    // core that had already answered. The deadline is what ends a real hang.
    console.warn(`uno: ${describeRequest(pending.path)} came back for another session; still waiting for its own answer`);
    return;
  }
  bridge.pending.delete(id);
  if (pending.timer) clearTimeout(pending.timer);
  if (pending.scope && accountView.changing && pending.path !== '/api/accounts/select') {
    pending.reject(requestError('Uno is switching accounts.', null, 409));
    return;
  }
  if (status >= 400) pending.reject(requestError((body && body.error) || 'request failed', body, status));
  else pending.resolve(body);
};

window.__unoEvent = (name, data, scope = '') => {
  if (name !== 'core_exit' && (accountView.changing || scope !== (accountView.snapshot?.scope || ''))) return;
  if (name === 'upload_progress') {
    if (!scope || !Number.isSafeInteger(data?.request_id) || data.request_id <= 0) return;
    const pending = bridge.pending.get(data.request_id);
    if (['/api/upload-b64', '/api/large-upload/send'].includes(pending?.path) && pending.scope === scope) pending.onUploadProgress?.(data);
    return;
  }
  handleEvent(name, data);
};

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    const fail = () => reject(requestError('could not read the file', { code: 'file_read_failed' }));
    reader.onerror = reader.onabort = fail;
    try { reader.readAsDataURL(file); } catch (_) { fail(); }
  });
}

// Keep existing small sends on the compatible path. Large attachments go
// through bounded chunks after an account-specific check by the core.
const SINGLE_UPLOAD = 64 * 1024 * 1024;
const MAX_LARGE_UPLOAD = 8000 * 512 * 1024;
const MAX_UPLOAD_CHUNK = 2 * 1024 * 1024;

async function api(path, { beforeUpload, onUploadProgress, ...options } = {}) {
  const method = (options.method || 'GET').toUpperCase();
  if (useBridge()) {
    let body = null;
    if (options.body instanceof FormData) {
      const file = options.body.get('file');
      if (file && file.size > SINGLE_UPLOAD) {
        throw new Error(`That file is ${Math.round(file.size / (1024 * 1024))} MB. Uno sends up to 64 MB at a time.`);
      }
      body = {
        peer: options.body.get('peer'),
        caption: options.body.get('caption') || '',
        filename: file && file.name,
        mime: file && file.type,
        data_b64: file ? await fileToBase64(file) : '',
      };
      body.silent = options.body.get('silent') === '1';
      if (options.body.get('audio') === '1') {
        body.audio = true;
        body.duration = Number(options.body.get('duration')) || 0;
      }
      // FileReader can outlive the chat/profile that approved this upload.
      beforeUpload?.();
      return bridge.request('/api/upload-b64', 'POST', body, onUploadProgress);
    }
    if (typeof options.body === 'string') {
      try { body = JSON.parse(options.body); } catch (e) { body = null; }
    }
    return bridge.request(path, method, body, onUploadProgress, options.deadlineMs || 0);
  }

  if (options.body instanceof FormData) beforeUpload?.();
  const res = await fetch(path, {
    headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    ...options,
  });
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) {
    const msg = (data && data.error) || res.statusText || 'request failed';
    throw requestError(msg, data, res.status);
  }
  return data;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// clipText shortens display text without splitting a character. A slice at a
// UTF-16 index can cut an emoji in half, which draws as a replacement glyph,
// and it counts a family emoji as seven characters. Intl.Segmenter keeps a
// grapheme cluster whole; Array.from is the fallback where it is missing, and
// it still cannot split a surrogate pair. The length guard keeps segmentation
// off the hot path: previews are clipped on every render, and a short string
// needs no walk.
function clipText(value, max) {
  const text = String(value == null ? '' : value);
  if (!(max > 0) || text.length <= max) return text;
  const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  let out = '', count = 0;
  for (const piece of (segmenter ? segmenter.segment(text) : Array.from(text))) {
    if (count >= max) return out + '\u2026';
    out += segmenter ? piece.segment : piece;
    count += 1;
  }
  return text;
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function hue(key) {
  let h = 0;
  for (let i = 0; i < String(key).length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
  return h;
}

function avatarStyle(key) {
  // Telegram picks one of seven gradients from the peer's id. Using the same
  // seven keeps a person the colour they already are in the app they came from.
  const id = Number(String(key).split(':')[1]) || 0;
  const index = Math.abs(id) % 7;
  return `background: var(--peer-${index})`;
}

const messageDates = {};

function timeOf(ts) {
  if (!ts) return '';
  const date = new Date(ts * 1000);
  if (!Number.isFinite(date.getTime())) return '';
  messageDates.clock ??= new Intl.DateTimeFormat(dateLocale(), { hour: '2-digit', minute: '2-digit' });
  return messageDates.clock.format(date);
}

/* A chat row has to say when, not just what time. A row whose last message is
   from three days ago showing "07:51 PM" reads as if it happened today, so a
   clock is only used for today and the label carries the distance from there. */
function rowTime(ts, formats = {}) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) {
    formats.clock ??= new Intl.DateTimeFormat(dateLocale(), { hour: '2-digit', minute: '2-digit' });
    return formats.clock.format(d);
  }
  const days = Math.floor((today.setHours(0, 0, 0, 0) - d.setHours(0, 0, 0, 0)) / 86400000);
  if (days >= 2 && days <= 6) {
    formats.weekday ??= new Intl.DateTimeFormat(dateLocale(), { weekday: 'long' });
    return formats.weekday.format(d);
  }
  return dayOf(ts, formats);
}

function dayOf(ts, formats = messageDates) {
  const d = new Date(ts * 1000);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, today)) return t('Today');
  if (same(d, y)) return t('Yesterday');
  const year = d.getFullYear() === today.getFullYear() ? undefined : 'numeric';
  const options = { day: 'numeric', month: 'short', year };
  if (!formats || !Number.isFinite(d.getTime())) return d.toLocaleDateString(dateLocale(), options);
  const key = year ? 'longDate' : 'shortDate';
  formats[key] ??= new Intl.DateTimeFormat(dateLocale(), options);
  return formats[key].format(d);
}

function bytes(n) {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

const toastSeen = new Map();

// One sentence per thing that went wrong. The same failure on the same action
// fires once, not once per attempt.
// A link dragged out of the window is a browser gesture: it hands the address
// to the desktop and leaves a ghost of the row behind. The window is an app, so
// a link only ever opens the way the app opens one - a click that the app
// answers itself.
document.addEventListener('dragstart', (event) => {
  const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (target) event.preventDefault();
}, true);

function toast(text, bad) {
  const key = (bad ? 'bad:' : 'ok:') + text;
  const now = Date.now();
  const last = toastSeen.get(key);
  if (last && now - last < 8000) return;
  toastSeen.set(key, now);
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 4200);
  setTimeout(() => el.remove(), 4700);
}

// A message Telegram asked to be shown as a dialog. Nothing closes it on a
// timer: it waits for a person, and Enter or Escape both dismiss it. Short
// informational notices stay toasts so they never block the window.
let shellPromptOpen = false;
let heldAlerts = [];

// The shell owns the window lifecycle, so its close prompt outranks a bot's
// alert. The shell calls this with true before it presents that prompt, and
// with false once the prompt is gone. While it is up, an alert is held rather
// than drawn underneath it, and the two are never focusable at the same time:
// only whatever is on top owns the keyboard, so Escape reaches one dialog.
window.__unoShellDialog = (presenting) => {
  shellPromptOpen = Boolean(presenting);
  if (shellPromptOpen) {
    const dialog = $('#alert-modal');
    if (dialog?.open) dialog.close();
    return;
  }
  drainHeldAlerts();
};

// Held alerts are released in the order they arrived, one at a time, so a second
// alert arriving behind the shell's prompt cannot overwrite the first.
function drainHeldAlerts() {
  if (shellPromptOpen || !heldAlerts.length) return;
  showAlert(heldAlerts.shift());
}

function showAlert(text) {
  const dialog = $('#alert-modal');
  if (!dialog) return;
  // An alert is not the only thing this dialog says: the message details use it
  // too, and they are not a warning.
  dialog.classList.remove('info');
  // A prompt over the whole window is up: this waits for it. If the prompt ends
  // in a close the page goes away with the held alert, which is correct.
  if (shellPromptOpen) { heldAlerts.push(text); return; }
  $('#alert-modal-text').textContent = text;
  $('#alert-modal-ok').textContent = t('OK');
  if (dialog.open) dialog.close();
  dialog.showModal();
  $('#alert-modal-ok').focus();
}

// The chat itself is drawn as a bookmark rather than as initials: a letter
// invented from a name that is not a name, for a chat that has no photo. It is
// this function and not avatarHTML() because the same key is also the account's
// own profile, and Settings and the rail draw the user's real photo with it.
function savedChatAvatarHTML(cls = '') {
  return `<div class="avatar ${cls}" aria-hidden="true" style="${avatarStyle(savedMessagesKey())}" data-saved-avatar><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z"/></svg></div>`;
}

function avatarHTML(key, title, cls = '') {
  if (isDeletedPeer(peerOf(key))) {
    return `<div class="avatar ${cls}" data-deleted-avatar aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="1.8"><circle cx="12" cy="8" r="3"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/></svg></div>`;
  }
  const name = esc(title || '?');
  return `<div class="avatar ${cls}" style="${avatarStyle(key)}" data-avatar="${esc(key)}" data-name="${name}">${esc(initials(title))}</div>`;
}

// Keep thumbnail requests below the native pipe's eight-request ceiling.
const mediaCache = new Map();
const mediaQueue = [];
let mediaRequests = 0;
// Longer than the core's own 120 seconds, so a real 404 wins the race and a slow
// download on a bad connection still finishes. This is the backstop for a reply
// that never comes at all, not a download timeout.
// The harness sets these before the page loads so the two timeouts can be
// exercised without a test that sits for two minutes. Nothing sets them in the
// packaged app.
const MEDIA_DEADLINE_MS = Number(globalThis.__unoMediaDeadlineMs) > 0 ? Number(globalThis.__unoMediaDeadlineMs) : 130000;
// Decoding a data URL is local work and should take milliseconds; a decode that
// never settles must not hold one of the two media slots for ever.
const MEDIA_DECODE_MS = Number(globalThis.__unoMediaDecodeMs) > 0 ? Number(globalThis.__unoMediaDecodeMs) : 15000;

function drainMediaQueue() {
  while (mediaRequests < 2 && mediaQueue.length) {
    const { path, key, entry, resolve } = mediaQueue.shift();
    if (entry.startAllowed && !entry.startAllowed()) {
      if (mediaCache.get(key) === entry) mediaCache.delete(key);
      resolve('');
      continue;
    }
    entry.startAllowed = null;
    mediaRequests++;
    (async () => {
      const reply = await api(path, { deadlineMs: MEDIA_DEADLINE_MS });
      if (entry.scope && (accountView.changing || chatMenuScope() !== entry.scope)) return '';
      const mime = (reply?.mime || 'image/jpeg').split(';')[0].trim().toLowerCase();
      // A gif and a video sticker arrive as video, so the queue hands back the
      // bytes for those as well. There is nothing to decode here: the element
      // that plays them does that.
      const isVideo = /^video\/(webm|mp4)$/.test(mime);
      if (!reply?.data || (!isVideo && !/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(mime))) return '';
      if (isVideo) {
        // A media element refuses a data: URL here ("rejected by URL safety
        // check"), so video bytes go through a blob URL instead. Same bytes,
        // same origin, and the element will play it.
        const binary = atob(reply.data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes], { type: mime }));
      }
      const src = `data:${mime};base64,${reply.data}`;
      const probe = new Image();
      probe.src = src;
      await withTimeout(probe.decode(), MEDIA_DECODE_MS, 'decode did not finish');
      return src;
    })().catch((err) => {
      console.warn(`uno: ${describeRequest(path)} failed: ${err?.message || err}`);
      return '';
    }).then((src) => {
      // Do not permanently cache a failure, but avoid hammering the pipe if
      // the same chat is redrawn. An explicit retry bypasses the cooldown.
      entry.until = src ? Infinity : Date.now() + 10000;
      resolve(src);
      for (const [key, candidate] of mediaCache) {
        if (mediaCache.size <= 48) break;
        if (candidate.until) mediaCache.delete(key);
      }
    }).finally(() => {
      mediaRequests--;
      drainMediaQueue();
    });
  }
}

function mediaSrc(path, retry = false, startAllowed = null, scope = '') {
  const key = scope ? `${scope}\n${path}` : path;
  const old = mediaCache.get(key);
  if (old && (!old.startAllowed || old.startAllowed()) &&
      (!old.until || old.until === Infinity || (!retry && old.until > Date.now()))) {
    return old.promise;
  }
  const entry = { until: 0, startAllowed, scope };
  entry.promise = new Promise((resolve) => {
    if (retry) mediaQueue.unshift({ path, key, entry, resolve });
    else mediaQueue.push({ path, key, entry, resolve });
  });
  mediaCache.set(key, entry);
  drainMediaQueue();
  return entry.promise;
}

async function showInlineImage(card, retry = false) {
  if (card.dataset.state === 'loading') return;
  if (card.classList.contains('missing') && !retry) {
    // Nothing to ask for yet: the message says the file is gone, so a request
    // would only be a refusal. The shape stays, the state says why, and the one
    // control offered is the retry, which does go and ask the core again - it
    // can refetch the message from Telegram, and that is the only thing that
    // can bring this photo back.
    card.dataset.state = 'missing';
    const retryButton = $('[data-retry-media]', card);
    if (retryButton) retryButton.hidden = false;
    return;
  }
  const photo = card.classList.contains('shot');
  const scope = photo ? chatMenuScope() : '';
  const current = () => card.isConnected && (!photo ||
    (scope && !accountView.changing && scope === chatMenuScope()));
  if (!current()) return;
  card.dataset.state = 'loading';
  const image = $('img[data-media]', card);
  const status = $('.inline-preview-status', card);
  const button = $('[data-retry-media]', card);
  if (status) status.textContent = t('Loading preview…');
  if (button) button.hidden = true;
  const video = $('video[data-media]', card);
  const media = video || image;
  const src = await mediaSrc(media.dataset.media, retry, photo ? current : null, scope);
  if (!current()) return;
  if (!src) {
    card.dataset.state = 'failed';
    if (status) status.textContent = t('Preview unavailable');
    if (button) button.hidden = false;
    return;
  }
  media.src = src;
  if (photo) media.dataset.photoScope = scope;
  media.hidden = false;
  if (video) {
    // A gif and a video sticker play by themselves, muted, the way they do in
    // every other client. A refusal to autoplay leaves the first frame up.
    video.play?.().catch(() => {});
    animControls(card, video);
  }
  const opener = $('[data-view-image]', card);
  if (opener) opener.hidden = false;
  const fallback = $('.inline-preview-fallback', card);
  if (fallback) fallback.hidden = true;
  card.dataset.state = 'ready';
}

/* Controls for a gif or a video sticker. It plays by itself, which is what
   people expect, but until now it could not be stopped: a chat full of them
   kept moving with no way to hold one still. The controls are per card, they
   only touch the element they belong to, and they ask for nothing over the
   network - the media is already here by the time they appear. */
const ANIM_SPEEDS = [0.5, 1, 2];
/* What the reader chose, per clip. Leaving a chat and coming back rebuilds the
   list, and a gif that restarted at full speed every time would make the pause
   button worthless. */
const animChoices = new Map();
function animSpeedLabel(rate) {
  return `${String(rate).replace(/\.0$/, '')}x`;
}
function animControls(card, video) {
  const bar = $('.inline-anim-controls', card);
  if (!bar || bar.dataset.wired === '1') return;
  bar.dataset.wired = '1';
  const toggle = $('[data-anim-toggle]', bar);
  const speed = $('[data-anim-speed]', bar);
  // A media url carries a peer and a message id but no account, and the same
  // pair means a different message on another account, so the account is part
  // of the key.
  const key = `${signedInAccount()}|${video.dataset.media || ''}`;
  const remembered = animChoices.get(key);
  if (remembered) {
    if (remembered.rate) video.playbackRate = remembered.rate;
    if (remembered.paused) video.pause?.();
  }
  const remember = () => animChoices.set(key, { paused: video.paused, rate: video.playbackRate });
  const paint = () => {
    const paused = video.paused;
    if (toggle) {
      toggle.textContent = paused ? t('Play') : t('Pause');
      toggle.setAttribute('aria-pressed', paused ? 'true' : 'false');
    }
    if (speed) {
      // The rate is written the same way in every language, and it is in the
      // name as well as on the button: a label that only said "Playback speed"
      // would leave a screen reader with no idea what the speed currently is.
      const label = animSpeedLabel(video.playbackRate);
      speed.textContent = label;
      speed.setAttribute('aria-label', `${t('Playback speed')}: ${label}`);
    }
  };
  // The controls sit inside the bubble, so a press must not reach whatever the
  // bubble does with a click.
  const hold = (event) => event.stopPropagation();
  if (toggle) {
    toggle.addEventListener('pointerdown', hold);
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      if (video.paused) video.play?.().catch(() => {});
      else video.pause?.();
      remember();
      paint();
    });
  }
  if (speed) {
    speed.addEventListener('pointerdown', hold);
    speed.addEventListener('click', (event) => {
      event.stopPropagation();
      const at = ANIM_SPEEDS.indexOf(video.playbackRate);
      const next = ANIM_SPEEDS[(at + 1) % ANIM_SPEEDS.length];
      video.playbackRate = next;
      remember();
      paint();
    });
  }
  for (const name of ['play', 'pause', 'ratechange']) video.addEventListener(name, () => { remember(); paint(); });
  paint();
  bar.hidden = false;
}

const inlinePreviewObserver = new IntersectionObserver((entries, observer) => {
  for (const { target, isIntersecting } of entries) {
    if (!target.isConnected || isIntersecting) observer.unobserve(target);
    if (target.isConnected && isIntersecting) void showInlineImage(target);
  }
}, { rootMargin: '240px' });

// A preview's picture is a band inside a card, not a photo to open: it loads
// when it is near the viewport, through the same queue and cache as every other
// picture, and it fills a box the card has already sized.
const pageMediaObserver = new IntersectionObserver((entries, observer) => {
  for (const { target, isIntersecting } of entries) {
    if (!target.isConnected || isIntersecting) observer.unobserve(target);
    if (target.isConnected && isIntersecting) void showPageMedia(target);
  }
}, { rootMargin: '240px' });

// The card is on screen with its words before this runs, and nothing here can
// make it wait: a picture that will not load takes its own band away instead of
// leaving a grey box where a photograph was promised.
async function showPageMedia(box) {
  if (box.dataset.state !== 'new') return;
  box.dataset.state = 'loading';
  const image = $('img[data-page-media]', box);
  if (!image) return;
  const src = await mediaSrc(image.dataset.pageMedia);
  if (!box.isConnected) return;
  if (!src) {
    box.hidden = true;
    box.dataset.state = 'failed';
    return;
  }
  image.src = src;
  image.hidden = false;
  box.dataset.state = 'ready';
}

function hydrateImages(root) {
  $$('.inline-preview[data-state="new"]', root).forEach((card) => inlinePreviewObserver.observe(card));
  $$('.page-media[data-state="new"]', root).forEach((box) => pageMediaObserver.observe(box));
  // Custom emoji are documents too, and they are drawn once the rows exist.
  paintCustomEmoji();
}

// A full chat list can have hundreds of avatars while the Windows pipe only
// accepts eight simultaneous requests. Give the account and open chat first
// chance and leave room for chat, message, and Settings requests.
const AVATAR_CONCURRENCY = 4;
const AVATAR_MISS_TTL = 30000;
const avatarCache = new Map();
const avatarQueue = [];
let avatarRequests = 0;
let avatarAccount = '';
const avatarLoads = new WeakMap();

function drainAvatarQueue() {
  while (avatarRequests < AVATAR_CONCURRENCY && avatarQueue.length) {
    const { key, entry, resolve } = avatarQueue.shift();
    if (avatarCache.get(key) !== entry) {
      resolve(null);
      continue;
    }
    avatarRequests++;
    avatarPicture(key).then((picture) => {
      entry.until = picture ? Infinity : Date.now() + AVATAR_MISS_TTL;
      resolve(picture);
    }).finally(() => {
      avatarRequests--;
      drainAvatarQueue();
    });
  }
}

async function avatarPicture(key) {
  const path = '/api/avatar-b64?peer=' + encodeURIComponent(key);
  for (const delay of [0, 250, 750]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const reply = await api(path);
      if (!reply?.data) return null;
      const img = new Image();
      img.alt = '';
      img.src = 'data:' + (reply.mime || 'image/jpeg') + ';base64,' + reply.data;
      await img.decode();
      return img;
    } catch (err) {
      // A missing or invalid image keeps its initials. Retry temporary IPC
      // pressure/timeouts, but never trap a genuine no-photo result in a loop.
      if (!(err.status >= 500 || err.status === 408)) return null;
    }
  }
  return null;
}

function avatarFor(key, priority) {
  let entry = avatarCache.get(key);
  if (entry && entry.until > Date.now()) {
    if (priority && entry.pending) {
      const pos = avatarQueue.findIndex((item) => item.entry === entry);
      if (pos > 0) avatarQueue.unshift(avatarQueue.splice(pos, 1)[0]);
    }
    return entry.promise;
  }
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  entry = { promise, until: Infinity, pending: true };
  promise.then(() => { entry.pending = false; });
  avatarCache.set(key, entry);
  const job = { key, entry, resolve };
  if (priority) avatarQueue.unshift(job);
  else avatarQueue.push(job);
  drainAvatarQueue();
  return promise;
}

function hydrateAvatar(el, priority = false) {
  const key = el?.dataset.avatar;
  if (!key || (avatarLoads.get(el) === key) || (el.dataset.avatarShown === key)) return;
  const account = avatarAccount;
  avatarLoads.set(el, key);
  avatarFor(key, priority).then((picture) => {
    if (avatarLoads.get(el) === key) avatarLoads.delete(el);
    if (!picture || !el.isConnected || key !== el.dataset.avatar || account !== avatarAccount) return;
    el.replaceChildren(picture.cloneNode());
    el.dataset.avatarShown = key;
  });
}

function hydrateAvatars(root) {
  $$('[data-avatar]', root).forEach((el) => hydrateAvatar(el));
}

/* ---------- login ---------- */

const PANES = {
  unconfigured: 'form-api',
  connecting: 'login-busy',
  need_phone: 'form-phone',
  need_code: 'form-code',
  need_password: 'form-password',
  need_signup: 'form-signup',
};

const STEP_OF = {
  unconfigured: 'api',
  connecting: 'api',
  need_phone: 'phone',
  need_code: 'code',
  need_password: 'code',
  need_signup: 'code',
  ready: 'ready',
};

// What the code screen says depends on where Telegram actually sent the code.
function codeChannelText(status) {
  const phone = status.phone || state.lastPhone || 'your phone';
  switch (status.code_channel) {
    case 'app':
      return 'Telegram sent the code to your Telegram app on your other devices.';
    case 'sms':
      return `Telegram sent the code by SMS to ${phone}.`;
    case 'call':
      return `Telegram is calling ${phone} and will read the code out.`;
    case 'flash':
      return `Telegram will call ${phone}. The last digits of the calling number are your code.`;
    case 'missed':
      return `Telegram will call ${phone} and hang up. The calling number is your code.`;
    default:
      return 'Telegram sent you a login code.';
  }
}

let cleanupRetry = null;

function pendingLogoutCleanup(status) {
  return status?.state === 'need_phone' && status.logout_cleanup_pending === true;
}

function unconfirmedSignOut(status) {
  return status?.state === 'need_phone' && status.sign_out_unconfirmed === true;
}

function renderLogoutCleanup(status) {
  const pending = pendingLogoutCleanup(status);
  const savedSignInPending = pending && status.logout_session_cleanup_pending === true;
  $('#logout-cleanup').hidden = !pending;
  $('#logout-cleanup-copy').textContent = t(savedSignInPending
    ? 'Uno could not remove this profile’s saved sign-in, so signing in cannot start until it is gone. Retry here; do not restart or switch accounts first.'
    : 'You’re signed out, but Uno couldn’t clear all cached chats and media for this account.');
  // While the saved sign-in is still on disk a new sign-in is refused, so the
  // form is not left looking usable: the retry is the only live control.
  const phoneForm = $('#form-phone');
  if (phoneForm) {
    phoneForm.querySelectorAll('input, button').forEach((el) => { el.disabled = savedSignInPending; });
    $('#login-blocked').hidden = !savedSignInPending;
    if (savedSignInPending) {
      $('#login-blocked').textContent = t('Signing in is blocked until the saved sign-in is removed. Use the retry above.');
    }
  }
  $('#logout-cleanup-retry').textContent = t(savedSignInPending ? 'Retry local sign-out cleanup' : 'Retry cache cleanup');
  $('#logout-cleanup-retry').disabled = !!cleanupRetry;
  if (!pending) $('#logout-cleanup-error').textContent = '';
  const unconfirmed = unconfirmedSignOut(status);
  if (unconfirmed) {
    $('#logout-unconfirmed').textContent = t(savedSignInPending
      ? 'Telegram could not be told, so the session may still be listed on your account.'
      : 'Signed out on this device. Telegram could not be told, so the session may still be listed on your account.');
  }
  $('#logout-unconfirmed').hidden = !unconfirmed;
}

function logoutCleanupError(status) {
  return t(status?.logout_session_cleanup_pending === true
    ? 'This device may still have the saved sign-in. Please retry.'
    : 'Local cleanup did not finish. You are still signed out.');
}

async function retryLogoutCleanup() {
  if (cleanupRetry || accountView.changing || !pendingLogoutCleanup(state.status)) return;
  const intent = { scope: accountView.snapshot?.scope || '' };
  const current = () => cleanupRetry === intent && !accountView.changing &&
    intent.scope === (accountView.snapshot?.scope || '') && pendingLogoutCleanup(state.status);
  const error = $('#logout-cleanup-error');
  cleanupRetry = intent;
  error.textContent = '';
  renderLogoutCleanup(state.status);
  try {
    const status = await api('/api/auth/logout-cleanup', { method: 'POST' });
    if (!current()) return;
    state.status = status;
    renderLogin(status);
    if (pendingLogoutCleanup(status)) error.textContent = logoutCleanupError(status);
  } catch (_) {
    if (current()) error.textContent = logoutCleanupError(state.status);
  } finally {
    if (cleanupRetry === intent) {
      cleanupRetry = null;
      renderLogoutCleanup(state.status);
    }
  }
}

function renderLogin(status) {
  if (emojiCurrent && !emojiCurrent()) closeEmoji();
  const login = $('#login');
  const app = $('#app');
  const ready = status.state === 'ready';
  login.hidden = ready;
  app.hidden = !ready;
  renderLogoutCleanup(status);

  if (ready) return;

  $('#boot').hidden = true;

  // Connecting is a progress state, not a blank page: the frame is up, the list
  // shows skeleton rows, and the pane says which step is running.
  if (status.state === 'connecting') {
    login.hidden = true;
    app.hidden = false;
    renderSkeletons();
    $('#empty-chat-copy').textContent = t('Connecting to Telegram…');
    return;
  }

  const pane = PANES[status.state] || 'form-api';
  $$('#login .pane').forEach((p) => { p.hidden = p.id !== pane; });
  if (state.lastPane && state.lastPane !== pane) {
    $('#login-error').hidden = true;
    $('#login-error').textContent = '';
  }
  state.lastPane = pane;
  $('#login-error').hidden = !status.error;
  $('#login-error').textContent = status.error || '';

  if (pane === 'form-code') {
    $('#code-channel').textContent = codeChannelText(status);
    $('#call-code').hidden = !status.can_call;
  }
  if (pane === 'form-password') {
    const hint = status.password_hint || '';
    $('#password-hint').hidden = !hint;
    $('#password-hint').textContent = hint ? `Hint: ${hint}` : '';
  }

  const step = STEP_OF[status.state] || 'api';
  const order = ['api', 'phone', 'code', 'ready'];
  const idx = order.indexOf(step);
  $$('#steps .step').forEach((s, i) => {
    s.classList.toggle('done', i < idx);
    // The step you are on is the wider pill; the ones behind it are filled.
    s.classList.toggle('current', i === idx);
  });
}

// A rate limit comes back with a wait attached, so the screen counts down and
// the button comes back on its own instead of leaving a dead end.
function requestError(message, body, status) {
  const err = new Error(message);
  if (status) err.status = status;
  if (typeof body?.code === 'string') err.code = body.code;
  // What a chat action that did not confirm actually knows: Telegram refused
  // it, it may have gone through, or nothing was attempted. The sentence alone
  // cannot say which, and the person reading it needs that difference.
  if (typeof body?.outcome === 'string') err.outcome = body.outcome;
  if (typeof body?.reason === 'string') err.reason = body.reason;
  if (body?.not_sent === true) err.notSent = true;
  if (Number.isSafeInteger(body?.limit_bytes) && body.limit_bytes > 0 && body.limit_bytes <= MAX_LARGE_UPLOAD) {
    err.limitBytes = body.limit_bytes;
  }
  if (body && typeof body.retry_after === 'number' && body.retry_after > 0) {
    err.retryAfter = body.retry_after;
  }
  return err;
}

function startWait(seconds) {
  clearInterval(state.waitTimer);
  const field = $('#login-error');
  let left = seconds;
  field.hidden = false;
  const tick = () => {
    if (left <= 0) {
      clearInterval(state.waitTimer);
      state.waitTimer = null;
      field.textContent = t('You can try again now.');
      $$('#login button.primary').forEach((b) => { b.disabled = false; });
      return;
    }
    const m = Math.floor(left / 60);
    const sec = String(left % 60).padStart(2, '0');
    field.textContent = t('Too many attempts. Telegram asks you to wait {wait}.').replace('{wait}', `${m}:${sec}`);
    left -= 1;
  };
  tick();
  state.waitTimer = setInterval(tick, 1000);
}

function loginFail(err) {
  $$('#login button.primary').forEach((b) => { b.disabled = false; });
  if (err && err.retryAfter) {
    startWait(err.retryAfter);
    $$('#login button.primary').forEach((b) => { b.disabled = true; });
    return;
  }
  $('#login-error').hidden = false;
  $('#login-error').textContent = err.message || String(err);
}

function loginBusy(form, on) {
  const btn = form.querySelector('button.primary');
  if (btn) btn.disabled = on;
}

function bindLogin() {
  const apps = $('#open-apps');
  if (apps) apps.addEventListener('click', () => openExternal('https://my.telegram.org/apps'));
  $('#logout-cleanup-retry').addEventListener('click', retryLogoutCleanup);
  $('#form-api').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#login-error').hidden = true;
    loginBusy(f, true);
    try {
      const status = await api('/api/setup', {
        method: 'POST',
        body: JSON.stringify({
          api_id: parseInt(f.api_id.value.trim(), 10) || 0,
          api_hash: f.api_hash.value.trim(),
        }),
      });
      state.status = status;
      renderLogin(status);
    } catch (err) { loginFail(err); }
    finally { loginBusy(f, false); }
  });

  $('#form-phone').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#login-error').hidden = true;
    loginBusy(f, true);
    try {
      const phone = f.phone.value.trim();
      state.lastPhone = phone;
      const status = await api('/api/auth/phone', {
        method: 'POST',
        body: JSON.stringify({ phone }),
      });
      state.status = status;
      renderLogin(status);
    } catch (err) { loginFail(err); }
    finally { loginBusy(f, false); }
  });

  $('#form-code').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#login-error').hidden = true;
    loginBusy(f, true);
    try {
      const status = await api('/api/auth/code', {
        method: 'POST',
        body: JSON.stringify({ code: f.code.value.trim() }),
      });
      state.status = status;
      renderLogin(status);
      if (status.state === 'ready') enterApp();
    } catch (err) { loginFail(err); }
    finally { loginBusy(f, false); }
  });

  $('#alert-modal-ok').addEventListener('click', () => $('#alert-modal').close());
  $('#alert-modal').addEventListener('close', () => drainHeldAlerts());

  $('#pw-toggle').addEventListener('click', () => {
    const input = $('#two-step-password');
    const shown = input.type === 'text';
    input.type = shown ? 'password' : 'text';
    $('#pw-toggle').textContent = shown ? t('Show') : t('Hide');
    input.focus();
  });

  $('#list-retry').addEventListener('click', () => { loadChats(1); });

  $('#resend-code').addEventListener('click', async () => {
    $('#login-error').hidden = true;
    try {
      const status = await api('/api/auth/resend', { method: 'POST', body: '{}' });
      state.status = status;
      renderLogin(status);
    } catch (err) { loginFail(err); }
  });

  $('#call-code').addEventListener('click', async () => {
    $('#login-error').hidden = true;
    try {
      const status = await api('/api/auth/call', { method: 'POST', body: '{}' });
      state.status = status;
      renderLogin(status);
    } catch (err) { loginFail(err); }
  });

  $('#form-signup').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#login-error').hidden = true;
    loginBusy(f, true);
    try {
      const status = await api('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({
          first_name: f.first_name.value,
          last_name: f.last_name.value,
        }),
      });
      state.status = status;
      renderLogin(status);
      if (status.state === 'ready') enterApp();
    } catch (err) { loginFail(err); }
    finally { loginBusy(f, false); }
  });

  $('#form-password').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#login-error').hidden = true;
    loginBusy(f, true);
    try {
      const status = await api('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({ password: f.password.value }),
      });
      state.status = status;
      renderLogin(status);
      if (status.state === 'ready') enterApp();
    } catch (err) { loginFail(err); }
    finally { loginBusy(f, false); }
  });
}

/* ---------- chat list ---------- */

const builtinFolders = [['all', 'All'], ['unread', 'Unread'], ['groups', 'Groups'], ['channels', 'Channels']];

function activeTelegramFolder() {
  return state.chatFolders.filters.find((f) => f.id > 0 && 'telegram:' + f.id === state.folder);
}

function folderCategory(peer) {
  if (peer.kind === 'chat' || peer.group) return 'group';
  if (peer.kind === 'channel') return 'channel';
  return 'user';
}

function dialogUnread(d) {
  return d.unread > 0 || d.unread_mark || d.unread_mentions > 0;
}

function matchesFolder(d, folder, now, tab = state.folder) {
  const archived = d.dialog.folder === 1;
  const category = folderCategory(d.peer);
  if (!folder) {
    if (tab === 'archive') return archived;
    if (archived) return false;
    if (tab === 'unread') return dialogUnread(d.dialog);
    if (tab === 'groups') return category === 'group';
    if (tab === 'channels') return category === 'channel';
    return true;
  }
  const key = d.peer.key;
  if (folder.exclude?.includes(key)) return false;
  if (folder.include?.includes(key) || folder.pinned?.includes(key)) return true;
  if (folder.exclude_archived && archived) return false;
  if (folder.exclude_read && !dialogUnread(d.dialog)) return false;
  if (folder.exclude_muted && chatMenuMuted(d, now) && !(d.dialog.unread_mentions > 0 && !archived)) return false;
  if (category === 'group') return !!folder.groups;
  if (category === 'channel') return !!folder.broadcasts;
  if (d.peer.bot) return !!folder.bots;
  // An unresolved or legacy peer hasn't been confirmed as a non-contact yet.
  return (folder.contacts && folder.non_contacts)
    || (d.peer.contact === true ? !!folder.contacts : d.peer.contact === false && !!folder.non_contacts);
}

// Reveal an item without scrolling its ancestors or moving focus.
function revealStripItem(strip, item, { axis = 'both', inset = 0 } = {}) {
  if (!item || !strip.clientWidth || !strip.clientHeight) return;
  const bounds = strip.getBoundingClientRect();
  const selected = item.getBoundingClientRect();
  const nearest = (start, end, viewStart, size) =>
    start < viewStart ? start - viewStart : Math.max(0, end - viewStart - size);
  const left = bounds.left + strip.clientLeft + inset;
  const top = bounds.top + strip.clientTop + inset;
  const x = axis === 'vertical' ? 0 : nearest(selected.left, selected.right, left, strip.clientWidth - 2 * inset);
  const y = axis === 'horizontal' ? 0 : nearest(selected.top, selected.bottom, top, strip.clientHeight - 2 * inset);
  if (x || y) strip.scrollBy(x, y);
}

// Moving or showing the strip must not hide the currently applied filter.
function revealFolderChip(bar, chip = $$('.chip', bar).find(chip => chip.dataset.folder === state.folder)) {
  // The list is one column in the sidebar, at both widths.
  revealStripItem(bar, chip, { axis: 'vertical' });
}

// The sidebar is one list at two widths. The header is the collapse control, and
// the width is remembered per profile. A window that still holds the old
// side-rail setting opens expanded: the strip above the chat list is gone, so
// there is nothing left for that setting to mean.
function setSidebarWidth(width, { remember = false } = {}) {
  const compact = width === 'compact';
  const sidebar = $('#sidebar');
  if (sidebar) sidebar.dataset.width = compact ? 'compact' : 'expanded';
  const app = $('#app');
  if (app) app.dataset.sidebar = compact ? 'compact' : 'expanded';
  const section = $('.sidebar-section');
  if (section) section.textContent = t('Folders');
  const head = $('#btn-sidebar-collapse');
  if (head) {
    head.setAttribute('aria-expanded', String(!compact));
    head.title = compact ? t('Expand folders') : t('Collapse folders');
    head.setAttribute('aria-label', head.title);
  }
  if (remember) {
    try { localStorage.setItem(profileKey('uno-sidebar-width'), compact ? 'compact' : 'expanded'); }
    catch (e) { /* keep this window's choice */ }
  }
  paintFolderTabs();
  revealFolderChip($('#folders'));
  hideCompactFolderTip();
  scheduleCompactFolderTip();
}

// Static line icons for the side rail when Telegram did not supply an emoji.
// They are the same 24x24 stroke drawings the rest of the rail uses, kept as
// path data: no icon font and nothing fetched, so a folder is drawn the moment
// the list is.
const folderIconPaths = {
  all: 'M4 5h16v14H4z M4 13h4l2 3h4l2-3h4',
  unread: 'M5 5h14v10H9l-4 4z M9 10h6',
  groups: 'M2 19v-1a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v1 M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6 M17 5a3 3 0 0 1 0 6 M16 14h2a4 4 0 0 1 4 4v1',
  channels: 'M3 11v5h5l8 3V6l-8 5z M8 16l2 4 M19 10l2-2 M19 15l2 2',
  archive: 'M4 8h16v12H4z M3 4h18v4H3z M9 12h6',
  folder: 'M3 7h6l2 2h10v11H3z',
  person: 'M12 4.2a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6 M5 20.5v-1.7A4.8 4.8 0 0 1 9.8 14h4.4a4.8 4.8 0 0 1 4.8 4.8v1.7',
  people: 'M9.5 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M2.5 20v-1.6A4.4 4.4 0 0 1 6.9 14h5.2a4.4 4.4 0 0 1 4.4 4.4V20 M16.4 5.6a3 3 0 0 1 0 5.8 M17.4 14.2h.6a4.3 4.3 0 0 1 4.3 4.3V20',
  bot: 'M5.5 9.5h13a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z M12 5.6v3.9 M12 3.2a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4 M9.6 12.8v1.7 M14.4 12.8v1.7 M9.6 16.6h4.8',
  star: 'M12 3.5l2.6 5.3 5.8.9-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.9z',
  work: 'M4 8h16v11H4z M9 8V5h6v3 M4 13h16',
  chat: 'M4 5h16v11H9l-5 4z',
  bell: 'M6 9a6 6 0 0 1 12 0v4l2 3H4l2-3z M10 19a2 2 0 0 0 4 0',
  bookmark: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z',
  heart: 'M12 20s-7-4.3-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.7-7 9-7 9z',
  bolt: 'M13 3 5 14h6l-1 7 8-11h-6z',
  pin: 'M12 3v9 M8 12h8l-1 4H9z M12 16v5',
  gift: 'M4 9h16v4H4z M5 13h14v8H5z M12 9v12 M8 9a2 2 0 1 1 4 0 M12 9a2 2 0 1 1 4 0',
};

// The palette a folder's icon can be set to from here. These are keys into the
// paths above, not markup: an icon is chosen from this list and never uploaded
// or pasted, so nothing a person or Telegram sends is ever drawn as SVG. The
// first seven are what a folder can mean; the rest are marks for telling
// folders apart when their rules don't say what they are.
const FOLDER_ICON_CHOICES = ['folder', 'unread', 'person', 'people', 'bot', 'groups', 'channels',
  'star', 'work', 'chat', 'bell', 'bookmark', 'heart', 'bolt', 'pin', 'gift'];
const FOLDER_ICON_LABELS = {
  folder: 'Folder', unread: 'Unread', person: 'Person', people: 'People', bot: 'Bot',
  groups: 'Groups', channels: 'Channels', star: 'Star', work: 'Work', chat: 'Chat',
  bell: 'Notifications', bookmark: 'Saved', heart: 'Favourites', bolt: 'Quick',
  pin: 'Pinned', gift: 'Gifts',
};

// A folder's icon choice is local, per profile, and tied to the folder it was
// made for. Telegram reuses a filter's id after that filter is deleted, so the
// title the icon was chosen under is stored beside it: a folder whose title has
// changed is a different folder, and it does not inherit an icon that was never
// meant for it.
function folderIconStoreKey(id) {
  return profileKey('uno-ficon:' + (signedInAccount() || '') + ':' + id);
}

function folderIconChoice(id, title) {
  try {
    const stored = JSON.parse(localStorage.getItem(folderIconStoreKey(id)) || 'null');
    if (!stored || !FOLDER_ICON_CHOICES.includes(stored.icon)) return '';
    return (stored.title || '') === (title || '') ? stored.icon : '';
  } catch (e) { return ''; }
}

function setFolderIconChoice(id, title, icon) {
  try {
    if (!icon) localStorage.removeItem(folderIconStoreKey(id));
    else localStorage.setItem(folderIconStoreKey(id), JSON.stringify({ icon, title: title || '' }));
  } catch (e) { /* a full or blocked store leaves the folder as it was */ }
  renderFolderChips();
}

// What a folder means, read from its own rules rather than from its name. The
// folders Telegram supplies - Unread, Personal, Bots, Groups, Channels - arrive
// as ordinary filters with no emoticon, which is why every one of them used to
// draw the same plain folder. A title is whatever language the folder was
// activated in and two folders can share one, so the switches on the filter are
// the only thing that says what a folder is.
function folderKind(folder) {
  if (!folder) return '';
  const kinds = [];
  if (folder.contacts) kinds.push('contacts');
  if (folder.non_contacts) kinds.push('non_contacts');
  if (folder.groups) kinds.push('groups');
  if (folder.broadcasts) kinds.push('broadcasts');
  if (folder.bots) kinds.push('bots');
  if (kinds.length) {
    const only = kinds.sort().join('+');
    if (only === 'bots') return 'bot';
    if (only === 'contacts') return 'person';
    if (only === 'contacts+non_contacts' || only === 'non_contacts') return 'people';
    if (only === 'groups') return 'groups';
    if (only === 'broadcasts') return 'channels';
    if (only === 'broadcasts+groups') return 'chat';
    return '';
  }
  // Unread is a switch on the chat rather than on the peer: Telegram's own
  // Unread folder is the one that carries it and names no kind of chat at all.
  if (folder.exclude_read) return 'unread';
  return '';
}

// The switches and lists that decide what a folder is, as one short string the
// rail's layout key can compare: a folder whose rules changed is drawn
// differently even when its name did not move. Only what the drawing reads goes
// in, so editing a folder's chats does not redraw the rail.
function folderRulesKey(folder) {
  if (!folder) return '';
  return [folder.contacts, folder.non_contacts, folder.groups, folder.broadcasts,
    folder.bots, folder.exclude_read, folder.exclude_muted, folder.exclude_archived,
    (folder.include || []).length > 0, (folder.pinned || []).length > 0,
    (folder.exclude || []).length > 0]
    .map((on) => (on ? '1' : '0')).join('');
}

// A folder with no rules at all is a new one. A plain folder says that better
// than a mark picked for it, and it is not a drawing the spread has to avoid.
function folderHasNoRules(folder) {
  return !folder || !(folder.include?.length || folder.pinned?.length || folder.exclude?.length ||
    folder.exclude_read || folder.exclude_muted);
}

// A folder with no semantic icon gets a stable mark from its own ID. The
// palette is finite, so marks may repeat; adding, renaming, reordering or
// choosing a different folder must never recolor an untouched folder.
const FOLDER_DEFAULT_ICONS = ['folder', 'star', 'work', 'chat', 'bell', 'bookmark', 'heart', 'bolt', 'pin', 'gift'];

function folderDefaultIcon(id) {
  let hash = 7;
  for (const ch of id || '') hash = (Math.imul(hash, 31) + ch.codePointAt(0)) >>> 0;
  return FOLDER_DEFAULT_ICONS[hash % FOLDER_DEFAULT_ICONS.length];
}

// What the rail last drew for each folder, so the picker can say which drawing
// is the folder's own rather than one a person chose.
let folderDefaults = new Map();

// In order: the icon picked here, Telegram's synced emoticon, the meaning of
// the folder's rules, its stable automatic mark, then a plain folder.
function folderRailGlyphs(tabs) {
  const kinds = tabs.map(([, , , folder]) => folderKind(folder));
  const chosen = tabs.map(([id, title]) => folderIconChoice(id, title));
  folderDefaults = new Map(tabs.map(([id, , emoticon, folder], i) => {
    if (!/^telegram:\d+$/.test(id)) return [id, Object.hasOwn(folderIconPaths, id) ? id : ''];
    if (emoticon && /\p{Extended_Pictographic}/u.test(emoticon)) return [id, ''];
    return [id, kinds[i] || (folderHasNoRules(folder) ? 'folder' : folderDefaultIcon(id))];
  }));
  return tabs.map(([id, , emoticon], i) => {
    if (chosen[i]) return { name: chosen[i], emoji: '', chosen: true };
    if (emoticon && /\p{Extended_Pictographic}/u.test(emoticon)) return { name: '', emoji: emoticon, chosen: false };
    return { name: folderDefaults.get(id) || '', emoji: '', chosen: false };
  });
}

function folderIcon(glyph) {
  if (!glyph || (!glyph.name && !glyph.emoji)) return null;
  const element = document.createElement('span');
  element.className = 'folder-icon';
  element.setAttribute('aria-hidden', 'true');
  if (!glyph.name) {
    element.textContent = glyph.emoji;
    return element;
  }
  if (!glyph.chosen) element.classList.add('folder-icon-default');
  element.dataset.folderIcon = glyph.name;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', folderIconPaths[glyph.name]);
  svg.append(path);
  element.append(svg);
  return element;
}

// What a folder is called in the rail. A title with no letters or digits in it
// is not a name: a folder titled "." or "..." is a placeholder someone left
// behind, and it used to be drawn as a bare dot - a row with no name at all.
// It gets the same short fallback as an empty one, short enough to fit the
// narrow rail without an ellipsis.
function folderTitle(title) {
  const clean = (title || '').trim();
  if (!clean) return t('Folder');
  // Only punctuation or invisible marks is a placeholder, not a name: "." and
  // "..." are what a half-made folder looks like. A letter, a digit or an emoji
  // is a name someone meant, and two emoji-only folders stay distinct.
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(clean)) return t('Folder');
  return clean;
}

// The compact rail's scroll container clips its children in both axes. Keep
// one painted label outside it, while the existing row owns its name/count
// and focus. No portal is interactive or replaces a folder button.
let compactFolderTipFrame = 0;
let compactFolderTipAnchor = null;
let compactFolderTipDismissed = null;
let compactFolderTipMode = 'pointer';
let compactFolderTipPointer = null;

function hideCompactFolderTip() {
  const tip = $('#compact-folder-tip');
  if (tip) {
    tip.hidden = true;
    tip.textContent = '';
  }
  compactFolderTipAnchor = null;
  compactFolderTipPointer = null;
}

function scheduleCompactFolderTip() {
  if (compactFolderTipFrame) return;
  compactFolderTipFrame = requestAnimationFrame(() => {
    compactFolderTipFrame = 0;
    syncCompactFolderTip();
  });
}

// The label is actionless and pointer-transparent, but it must stay readable
// while the pointer travels from the chip through the gap and over the label.
// Use the union of the two bounds as a corridor, without intercepting clicks
// or adding a second focus stop. Another hovered chip always wins.
function compactFolderTipUnderPointer() {
  const chip = compactFolderTipAnchor, point = compactFolderTipPointer;
  const tip = $('#compact-folder-tip');
  if (!chip?.isConnected || !point || !tip || tip.hidden) return null;
  const a = chip.getBoundingClientRect(), b = tip.getBoundingClientRect();
  return point.x >= Math.min(a.left, b.left) && point.x <= Math.max(a.right, b.right) &&
    point.y >= Math.min(a.top, b.top) && point.y <= Math.max(a.bottom, b.bottom) ? chip : null;
}

function syncCompactFolderTip() {
  const bar = $('#folders'), sidebar = $('#sidebar'), app = $('#app');
  if (!bar || !sidebar || !app || sidebar.dataset.width !== 'compact' ||
      app.hidden || accountView.changing || state.status?.state !== 'ready' ||
      bar.dataset.tipScope !== chatMenuScope() || bar.dataset.tipOwner !== signedInAccount() ||
      folderMenuTarget || !sidebar.getClientRects().length) {
    hideCompactFolderTip();
    return;
  }
  const hovered = bar.querySelector('.chip:hover');
  const focused = bar.contains(document.activeElement) &&
    document.activeElement.matches('.chip:focus-visible') ? document.activeElement : null;
  const retained = compactFolderTipUnderPointer();
  const chip = compactFolderTipMode === 'focus' ? focused || hovered || retained : hovered || retained || focused;
  if (compactFolderTipDismissed && compactFolderTipDismissed !== chip) compactFolderTipDismissed = null;
  const text = chip?.querySelector('.folder-tip')?.textContent;
  if (!text || chip === compactFolderTipDismissed || !chip.isConnected) {
    hideCompactFolderTip();
    return;
  }
  const row = chip.getBoundingClientRect(), list = bar.getBoundingClientRect();
  const mid = (row.top + row.bottom) / 2;
  if (!row.width || !row.height || mid < list.top || mid > list.bottom) {
    hideCompactFolderTip();
    return;
  }
  let tip = $('#compact-folder-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'compact-folder-tip';
    tip.className = 'compact-folder-tip';
    tip.dir = 'auto';
    tip.setAttribute('aria-hidden', 'true'); // the button already exposes its name/count
    app.append(tip);
  }
  if (tip.textContent !== text) tip.textContent = text;
  tip.hidden = false;
  compactFolderTipAnchor = chip;
  // Place on the reading side of the entire rail, not beyond a clipped chip.
  const side = sidebar.getBoundingClientRect();
  const rtl = getComputedStyle(sidebar).direction === 'rtl';
  const x = rtl ? side.left - 8 - tip.offsetWidth : side.right + 8;
  const y = mid - tip.offsetHeight / 2;
  tip.style.left = Math.max(8, Math.min(x, innerWidth - tip.offsetWidth - 8)) + 'px';
  tip.style.top = Math.max(8, Math.min(y, innerHeight - tip.offsetHeight - 8)) + 'px';
}

function bindCompactFolderTip(bar) {
  bar.addEventListener('pointerover', (event) => {
    const chip = event.target.closest('.chip');
    if (chip && (!(event.relatedTarget instanceof Node) || !chip.contains(event.relatedTarget))) compactFolderTipDismissed = null;
    compactFolderTipMode = 'pointer';
    compactFolderTipPointer = { x: event.clientX, y: event.clientY };
    scheduleCompactFolderTip();
  });
  bar.addEventListener('pointerout', (event) => {
    compactFolderTipPointer = event.relatedTarget ? { x: event.clientX, y: event.clientY } : null;
    scheduleCompactFolderTip();
  });
  document.addEventListener('pointermove', (event) => {
    if (!compactFolderTipAnchor || event.pointerType === 'touch') return;
    compactFolderTipPointer = { x: event.clientX, y: event.clientY };
    scheduleCompactFolderTip();
  }, { passive: true });
  document.addEventListener('pointerout', (event) => {
    if (compactFolderTipAnchor && !event.relatedTarget) {
      compactFolderTipPointer = null;
      scheduleCompactFolderTip();
    }
  });
  bar.addEventListener('focusin', () => {
    compactFolderTipMode = 'focus';
    compactFolderTipDismissed = null;
    scheduleCompactFolderTip();
  });
  bar.addEventListener('focusout', scheduleCompactFolderTip);
  bar.addEventListener('scroll', scheduleCompactFolderTip, { passive: true });
  window.addEventListener('resize', scheduleCompactFolderTip);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && compactFolderTipAnchor) {
      compactFolderTipDismissed = compactFolderTipAnchor;
      hideCompactFolderTip();
    }
  });
}

function renderFolderChips() {
  const bar = $('#folders');
  if (!bar) return;
  bar.dataset.tipScope = chatMenuScope();
  bar.dataset.tipOwner = signedInAccount();
  // Telegram may place All Chats after a custom folder. Preserve that order.
  const synced = state.chatFolders.filters;
  let tabs;
  const hasCustom = synced.some((f) => f.id > 0);
  if (hasCustom) {
    tabs = synced.map((f) => f.id === 0
      ? ['all', t('All')]
      : ['telegram:' + f.id, folderTitle(f.title), f.emoticon || '', f]);
    if (!tabs.some(([id]) => id === 'all')) tabs.unshift(['all', t('All')]);
  } else {
    tabs = builtinFolders.map(([id, title]) => [id, t(title)]);
  }
  // The archive is always reachable: a section you cannot see is a section
  // you cannot tidy chats into.
  tabs.push(['archive', t('Archive')]);
  if (!tabs.some(([id]) => id === state.folder)) state.folder = 'all';

  // The icon a folder is drawn with is part of what the bar is showing, so a
  // change to it rebuilds the chips: the rest of the layout is unchanged, and
  // the bar only redraws when this string moves. The key is the folder itself
  // and the icon set by hand, not the drawing: the drawing is a function of
  // those, so comparing them is the same question asked more cheaply - a folder
  // switch rebuilds nothing and pays nothing for the icons.
  const layout = JSON.stringify(tabs.map(([id, title, icon, folder]) =>
    [id, title, icon, folderIconChoice(id, title), folderRulesKey(folder)]));
  if (bar.dataset.layout !== layout) {
    // Decided for the whole rail at once: a folder's mark depends on the ones
    // its neighbours took.
    const glyphs = folderRailGlyphs(tabs);
    closeFolderMenu(true);
    const focused = bar.contains(document.activeElement) ? document.activeElement.dataset.folder : null;
    const scroll = bar.scrollLeft;
    bar.replaceChildren(...tabs.map(([id, title], i) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.folder = id;
      chip.setAttribute('aria-haspopup', 'menu');
      chip.setAttribute('aria-expanded', 'false');
      chip.title = title;
      const label = document.createElement('span');
      label.className = 'folder-label';
      // Align the control to the interface direction. Only the title's text
      // runs in its own direction, so icon and count don't swap sides.
      label.dir = 'auto';
      label.textContent = title;
      const badge = document.createElement('bdi');
      badge.className = 'folder-badge';
      badge.dir = 'ltr'; // Keep the capped count's trailing + after its digits.
      badge.setAttribute('aria-hidden', 'true');
      badge.hidden = true;
      // Compact draws the name and the count on hover or focus: the same words
      // the expanded row shows, so collapsing loses no information.
      const tip = document.createElement('span');
      tip.className = 'folder-tip';
      tip.setAttribute('aria-hidden', 'true');
      const glyph = folderIcon(glyphs[i]);
      if (glyph) chip.append(glyph);
      chip.append(label, badge, tip);
      return chip;
    }));
    bar.dataset.layout = layout;
    bar.scrollLeft = scroll;
    // One row is in the Tab order and the arrows move between them, the same
    // pattern the emoji categories use: a list of twelve folders is not twelve
    // Tab stops before the chat list.
    paintFolderTabs();
    if (focused) {
      const chips = $$('.chip', bar);
      (chips.find((chip) => chip.dataset.folder === focused)
        || chips.find((chip) => chip.dataset.folder === state.folder))?.focus({ preventScroll: true });
    }
  }
  // Use the same membership rules as the list and count each unread chat
  // once. The count describes local synced chats, including while offline.
  // Every filter tab shows how many unread chats it holds, not only the custom
  // Telegram ones. An account with no custom folders still has All, Unread,
  // Groups and Channels, and those tabs were counted as if they did not exist:
  // the list carried unread badges on rows while the tab above it stayed silent.
  const unread = state.dialogs.filter((d) => dialogUnread(d.dialog));
  const byTab = new Map(synced.filter((f) => f.id > 0).map((f) => ['telegram:' + f.id, f]));
  const now = Date.now() / 1000;
  const numbers = new Intl.NumberFormat(document.documentElement.lang || 'en');
  for (const chip of $$('.chip', bar)) {
    const tab = chip.dataset.folder;
    const active = tab === state.folder;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
    const badge = chip.querySelector('.folder-badge');
    const count = unread.reduce((n, d) => n + Number(!!matchesFolder(d, byTab.get(tab), now, tab)), 0);
    // The badge keeps its column whether or not this folder has unreads: the
    // column is fixed so the labels end on one axis, and a hidden element would
    // take its space with it.
    badge.hidden = false;
    badge.style.visibility = count ? '' : 'hidden';
    const display = count > 99 ? numbers.format(99) + '+' : numbers.format(count);
    if (count && badge.textContent !== display) badge.textContent = display;
    chip.dataset.unread = count ? '1' : '0';
    const tip = chip.querySelector('.folder-tip');
    const tipText = count ? `${chip.title} · ${numbers.format(count)}` : chip.title;
    if (tip && tip.textContent !== tipText) tip.textContent = tipText;
    if (count) chip.setAttribute('aria-label', `${chip.title} · ${t('Unread chats')}: ${numbers.format(count)}`);
    else chip.removeAttribute('aria-label');
  }
  scheduleCompactFolderTip();
}

// One folder row is the list's Tab stop, and the arrows move between rows in the
// reading direction. Home and End jump to the ends, Shift+F10 opens the row's menu
// where a keyboard has no right-click, and the selected row keeps the stop so the
// Tab order does not move under the reader when the filter changes.
function paintFolderTabs() {
  const bar = $('#folders');
  if (!bar) return;
  const chips = $$('.chip', bar);
  if (!chips.length) return;
  const active = chips.find((chip) => chip.dataset.folder === state.folder) || chips[0];
  for (const chip of chips) chip.tabIndex = chip === active ? 0 : -1;
}

function folderListKeydown(event) {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  const bar = $('#folders');
  const chip = event.target.closest('.chip');
  if (!bar || !chip) return;
  // Shift+F10 and the context-menu key belong to bindFolderMenu's own handler.
  if (event.shiftKey) return;
  const chips = $$('.chip', bar);
  const at = chips.indexOf(chip);
  const step = getComputedStyle(bar).direction === 'rtl' ? -1 : 1;
  let to;
  switch (event.key) {
    case 'ArrowDown': to = at + 1; break;
    case 'ArrowUp': to = at - 1; break;
    case 'ArrowRight': to = at + step; break;
    case 'ArrowLeft': to = at - step; break;
    case 'Home': to = 0; break;
    case 'End': to = chips.length - 1; break;
    default: return;
  }
  const next = chips[to];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

let folderMenuTarget = null;
let folderSettingsReturn = null;
const folderMenuActions = {
  open: ['Open folder', '<path d="M3 7h6l2 2h10v11H3z"/><path d="M3 7V5h6l2 2h8v2"/>'],
  preview: ['Preview folder', '<path d="M3 7h6l2 2h10v11H3z"/><path d="m10 13 2 2 4-4"/>'],
  icon: ['Folder icon…', '<path d="M3 7h6l2 2h10v11H3z"/><path d="M12 13v5m-2.5-2.5L12 18l2.5-2.5"/>'],
  settings: ['Folder layout settings…', '<path d="M4 7h16M4 12h16M4 17h16"/><path d="M9 5v4m6 1v4m-4 1v4"/>'],
};

function validFolderMenuTarget(target) {
  return target && target.chip.isConnected && !accountView.changing &&
    !$('#app').hidden && state.status?.state === 'ready' && target.scope === chatMenuScope();
}

function closeFolderMenu(restore = false) {
  const target = folderMenuTarget;
  if (!target) return;
  folderMenuTarget = null;
  $('#folder-menu').hidden = true;
  target.chip.setAttribute('aria-expanded', 'false');
  if (restore && validFolderMenuTarget(target) && target.chip.getClientRects().length) {
    target.chip.focus({ preventScroll: true });
  }
}

/* A Telegram folder is a set of rules applied on Telegram's side. Until now the
   only way to learn what those rules matched was to apply the filter and count
   the rows that arrived. This reads the rules back in words and lists the chats
   they currently match, without changing which tab the person is on. */
function folderRuleSummary(folder) {
  const kinds = [];
  if (folder.contacts) kinds.push(t('Contacts'));
  if (folder.non_contacts) kinds.push(t('Non-contacts'));
  if (folder.groups) kinds.push(t('Groups'));
  if (folder.broadcasts) kinds.push(t('Channels'));
  if (folder.bots) kinds.push(t('Bots'));
  const parts = [kinds.length ? kinds.join(', ') : t('Only the chats Telegram puts in this folder')];
  const excludes = [];
  if (folder.exclude_muted) excludes.push(t('muted'));
  if (folder.exclude_read) excludes.push(t('read'));
  if (folder.exclude_archived) excludes.push(t('archived'));
  if (excludes.length) parts.push(`${t('excluding')} ${excludes.join(', ')}`);
  const added = new Set([...(folder.include || []), ...(folder.pinned || [])]).size;
  if (added) {
    parts.push(added === 1 ? t('1 chat Telegram adds by name') : t('{count} chats Telegram adds by name')
      .replace('{count}', new Intl.NumberFormat(dateLocale()).format(added)));
  }
  return parts.join(' · ');
}

// Previews use the same filters, exceptions and pin order as the applied tab.
function folderRows(folder, now, tab) {
  const pins = new Map((folder?.pinned || []).map((key, i) => [key, i]));
  const rows = state.dialogs.filter((d) => matchesFolder(d, folder, now, tab));
  if (folder) {
    const rank = (d) => pins.get(d.peer.key) ?? Infinity;
    // Folder pin order comes from Telegram; pins in All don't carry over.
    rows.sort((a, b) => (rank(a) - rank(b)) || (b.dialog.order_ts - a.dialog.order_ts));
  }
  return { rows, pins };
}

let folderPreview = null;

function currentPreviewFolder() {
  if (!folderPreview || accountView.changing || $('#app').hidden ||
      !folderPreview.account || signedInAccount() !== folderPreview.account ||
      chatMenuScope() !== folderPreview.scope) return null;
  return state.chatFolders.filters.find(f => 'telegram:' + f.id === folderPreview.id);
}

function openFolderPreview(id) {
  folderPreview = { id, scope: chatMenuScope(), account: signedInAccount() };
  refreshFolderPreview();
  if (!folderPreview) return;
  $('#folder-preview').hidden = false;
  $('#folder-preview-close').focus({ preventScroll: true });
}

function refreshFolderPreview() {
  if (!folderPreview) return;
  const folder = currentPreviewFolder();
  if (!folder) return closeFolderPreview(true);
  const { rows } = folderRows(folder, Date.now() / 1000, folderPreview.id);
  $('#folder-preview-title').textContent = folder.title || t('Telegram folder');
  $('#folder-preview-rules').textContent = folderRuleSummary(folder);
  const count = rows.length === 1 ? t('1 chat now')
    : rows.length ? t('{count} chats now').replace('{count}', new Intl.NumberFormat(dateLocale()).format(rows.length))
    : t('Nothing matches these rules yet.');
  const status = $('#folder-preview-count');
  if (status.textContent !== count) status.textContent = count;
  const list = $('#folder-preview-list');
  const html = rows.map(d => `<button type="button" class="folder-preview-row" data-peer="${esc(d.peer.key)}">
      ${d.peer.key === savedMessagesKey() ? savedChatAvatarHTML() : avatarHTML(d.peer.key, peerTitle(d.peer))}
      <span class="folder-preview-name" dir="auto">${esc(peerTitle(d.peer, t('Unnamed')))}</span>
      ${d.dialog.unread > 0 ? `<bdi class="folder-preview-badge">${d.dialog.unread > 99 ? '99+' : d.dialog.unread}</bdi>` : ''}
    </button>`).join('');
  if (html === folderPreview.html) return;
  const focused = list.contains(document.activeElement) && document.activeElement.dataset.peer;
  folderPreview.html = html;
  list.innerHTML = html;
  hydrateAvatars(list);
  if (focused) {
    const row = $$('.folder-preview-row', list).find(el => el.dataset.peer === focused);
    (row || $('#folder-preview-close')).focus({ preventScroll: true });
  }
}

function closeFolderPreview(restore = false) {
  if (!folderPreview) return;
  $('#folder-preview').hidden = true;
  $('#folder-preview-list').replaceChildren();
  for (const id of ['title', 'count', 'rules']) $('#folder-preview-' + id).textContent = '';
  const back = folderPreview;
  folderPreview = null;
  if (restore) restoreFolderSettingsFocus(back);
}

// The folder icon picker. Local only: it writes one key in this profile's
// storage and never touches the Telegram filter, so a folder keeps the icon
// Telegram synced for it and this is a drawing on top of it.
let folderIconTarget = null;

function openFolderIconPicker(id) {
  const folder = state.chatFolders.filters.find((f) => f && 'telegram:' + f.id === id);
  if (!folder || !/^telegram:\d+$/.test(id)) return;
  folderIconTarget = { id, title: folder.title || '', scope: chatMenuScope(), account: signedInAccount() };
  $('#folder-icon-folder').textContent = folder.title || t('Telegram folder');
  renderFolderIconPicker();
  $('#folder-icon').showModal();
  const current = folderIconChoice(id, folder.title || '');
  const at = $$('#folder-icon-grid [data-icon]').find((button) => button.dataset.icon === current);
  (at || $('#folder-icon-grid [data-icon]') || $('#folder-icon-close')).focus({ preventScroll: true });
}

function folderIconTargetCurrent() {
  const target = folderIconTarget;
  if (!target || accountView.changing || chatMenuScope() !== target.scope ||
      signedInAccount() !== target.account) return null;
  const folder = state.chatFolders.filters.find((f) => f && 'telegram:' + f.id === target.id);
  if (!folder || (folder.title || '') !== target.title) return null;
  return target;
}

function renderFolderIconPicker() {
  const target = folderIconTarget;
  const grid = $('#folder-icon-grid');
  const chosen = target ? folderIconChoice(target.id, target.title) : '';
  // The drawing the folder has without a choice: what the rail is showing now,
  // so the picker does not open on a folder whose icon is nowhere in the grid.
  const drawn = target ? (folderDefaults.get(target.id) || '') : '';
  // Retain the actual buttons when the selection changes: recreating the
  // focused button drops keyboard focus out of the modal.
  if (!grid.firstElementChild) {
    grid.innerHTML = FOLDER_ICON_CHOICES.map((name) => `
      <button type="button" class="folder-icon-choice" data-icon="${esc(name)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${folderIconPaths[name]}"/></svg>
      </button>`).join('');
  }
  const choices = $$('[data-icon]', grid);
  for (const button of choices) {
    const name = button.dataset.icon;
    const label = t(FOLDER_ICON_LABELS[name]);
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(name === chosen));
    button.dataset.default = String(!chosen && name === drawn);
  }
  const useTelegram = $('#folder-icon-telegram');
  const reset = $('#folder-icon-reset');
  const focused = document.activeElement;
  useTelegram.disabled = !chosen;
  reset.disabled = !folderIconsChosen();
  if ((focused === useTelegram && useTelegram.disabled) || (focused === reset && reset.disabled)) {
    (choices[0] || $('#folder-icon-close')).focus();
  }
}

// Every folder icon this profile has set, so Reset can say what it does and
// stay disabled when there is nothing to undo.
function folderIconsChosen() {
  const marker = profileKey('uno-ficon:' + (signedInAccount() || '') + ':');
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key && key.startsWith(marker)) return true;
  }
  return false;
}

function bindFolderIconPicker() {
  const dialog = $('#folder-icon');
  $('#folder-icon-grid').addEventListener('click', (event) => {
    const button = event.target.closest('[data-icon]');
    const target = button && folderIconTargetCurrent();
    if (!target || !FOLDER_ICON_CHOICES.includes(button.dataset.icon)) return;
    setFolderIconChoice(target.id, target.title, button.dataset.icon);
    renderFolderIconPicker();
  });
  $('#folder-icon-telegram').addEventListener('click', () => {
    const target = folderIconTargetCurrent();
    if (!target) return;
    setFolderIconChoice(target.id, target.title, '');
    renderFolderIconPicker();
  });
  $('#folder-icon-reset').addEventListener('click', () => {
    const target = folderIconTargetCurrent();
    if (!target) return;
    const marker = profileKey('uno-ficon:' + (signedInAccount() || '') + ':');
    for (const key of [...Object.keys(localStorage)].filter((k) => k.startsWith(marker))) {
      try { localStorage.removeItem(key); } catch (e) { /* nothing to undo */ }
    }
    renderFolderChips();
    renderFolderIconPicker();
  });
  $('#folder-icon-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { folderIconTarget = null; });
}

function showFolderMenu(chip, point) {
  const target = { chip, scope: chatMenuScope() };
  if (!validFolderMenuTarget(target) || !target.scope) return false;
  closeFolderMenu();
  folderMenuTarget = target;
  hideCompactFolderTip();
  chip.setAttribute('aria-expanded', 'true');
  const menu = $('#folder-menu');
  menu.setAttribute('aria-label', `${t('Folder actions')}: ${chip.title}`);
  $('#folder-menu-title').textContent = chip.title;
  // Preview is only offered for a Telegram folder. Previewing "All" or
  // "Unread" would describe a tab the person is already looking at. "settings"
  // stays last so the End/ArrowDown path through this menu does not move.
  const telegram = /^telegram:\d+$/.test(chip.dataset.folder);
  const actions = chip.dataset.folder === state.folder
    ? (telegram ? ['preview', 'icon', 'settings'] : ['settings'])
    : (telegram ? ['open', 'preview', 'icon', 'settings'] : ['open', 'settings']);
  $('#folder-menu-actions').innerHTML = actions.map(action => {
    const [label, icon] = folderMenuActions[action];
    return `<button type="button" role="menuitem" tabindex="-1" data-folder-action="${action}">
      <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span>${esc(t(label))}</span>
    </button>`;
  }).join('');
  menu.style.left = menu.style.top = '0px';
  menu.hidden = false;
  const bounds = chip.getBoundingClientRect();
  const rtl = document.documentElement.dir === 'rtl';
  const x = point?.x ?? (rtl ? bounds.right : bounds.left);
  const y = point?.y ?? bounds.bottom;
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const top = y + h > innerHeight - 8 ? (point?.y ?? bounds.top) - h : y;
  menu.style.left = Math.max(8, Math.min(rtl ? x - w : x, innerWidth - w - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px';
  $('[role="menuitem"]', menu).focus({ preventScroll: true });
  return true;
}

function bindFolderMenu() {
  const bar = $('#folders');
  const menu = $('#folder-menu');
  bar.addEventListener('contextmenu', event => {
    const chip = event.target.closest('.chip[data-folder]');
    if (!chip) return;
    const point = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null;
    if (showFolderMenu(chip, point)) event.preventDefault();
  });
  bar.addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    const chip = event.target.closest('.chip[data-folder]');
    if (chip && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && showFolderMenu(chip)) {
      event.preventDefault();
    }
  });
  bar.addEventListener('keydown', folderListKeydown);
  bindCompactFolderTip(bar);
  menu.addEventListener('click', event => {
    const button = event.target.closest('[data-folder-action]');
    if (!event.isTrusted || !button) return;
    const target = folderMenuTarget;
    closeFolderMenu(true);
    if (!validFolderMenuTarget(target)) return;
    if (button.dataset.folderAction === 'open') {
      // Reuse ordinary chip activation, including its placement/scroll behavior.
      target.chip.click();
    } else if (button.dataset.folderAction === 'preview') {
      openFolderPreview(target.chip.dataset.folder);
    } else if (button.dataset.folderAction === 'icon') {
      openFolderIconPicker(target.chip.dataset.folder);
    } else if (button.dataset.folderAction === 'settings' && !$('#settings').open) {
      // Folder sync can replace the invoking button while Settings is open.
      // Use its identity, not its DOM node, to return to the same folder.
      folderSettingsReturn = { id: target.chip.dataset.folder, scope: target.scope, account: signedInAccount() };
      openSettingsAndExtras();
      // The position switch is gone with the strip: the sidebar's width is its own
      // control, so this lands on the first control of the dialog that is left.
      ($('#settings-close') || $('#settings')).focus();
    }
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Tab' || event.key === 'Escape') {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      closeFolderMenu(true);
      return;
    }
    const buttons = $$('[role="menuitem"]', menu);
    const index = buttons.indexOf(document.activeElement);
    let next;
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % buttons.length; break;
      case 'ArrowUp': next = (index + buttons.length - 1) % buttons.length; break;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next]?.focus();
  });
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) closeFolderMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target)) closeFolderMenu(false);
  });
  document.addEventListener('contextmenu', event => {
    if (!bar.contains(event.target) && !menu.contains(event.target)) closeFolderMenu(false);
  });
  bar.addEventListener('scroll', () => closeFolderMenu(true), { passive: true });
  window.addEventListener('resize', () => closeFolderMenu(true));

  // The preview panel. Escape and the close button both return the keyboard to
  // the chip the preview started from, which may have been rebuilt while it was
  // open.
  const panel = $('#folder-preview');
  $('#folder-preview-close').addEventListener('click', () => closeFolderPreview(true));
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeFolderPreview(true);
  });
  $('#folder-preview-list').addEventListener('click', event => {
    const row = event.target.closest('.folder-preview-row[data-peer]');
    if (!row || !event.isTrusted) return;
    const folder = currentPreviewFolder();
    const key = row.dataset.peer;
    const entry = state.dialogs.find(d => d.peer.key === key);
    const valid = folder && entry && matchesFolder(entry, folder, Date.now() / 1000, folderPreview.id);
    closeFolderPreview(true);
    if (valid) openPeer(key);
  });
  document.addEventListener('pointerdown', event => {
    if (panel.hidden || panel.contains(event.target)) return;
    if (event.target.closest('#folder-menu') || event.target.closest('#folders')) return;
    closeFolderPreview(false);
  });
}

function applyChatFolders(snapshot) {
  state.chatFolders = {
    filters: Array.isArray(snapshot?.filters) ? snapshot.filters.filter((f) => f && Number.isSafeInteger(f.id) && f.id >= 0) : [],
    mute_default: snapshot?.mute_default,
  };
}

// Reaction chips under a bubble, and the eight the picker offers.
const QUICK_REACTIONS = ['\u{1F44D}', '\u2764\uFE0F', '\u{1F602}', '\u{1F389}', '\u{1F525}', '\u{1F44F}', '\u{1F62E}', '\u{1F622}'];

function reactionsHTML(m) {
  if (!m.reactions) return '';
  let list = [];
  try { list = JSON.parse(m.reactions); } catch (e) { return ''; }
  if (!Array.isArray(list) || !list.length) return '';
  // A custom emoji reaction is a document, not an emoji, and only a premium
  // account may add one. The pill keeps its count, which is public and worth
  // seeing, but a free account's pill is not a button: it cannot be clicked,
  // and it says why. Removing your own stays allowed, so a lapsed account can
  // always take it off.
  const premium = Boolean(state.status?.self?.premium);
  const chips = list.map((r) => {
    const label = r.emoji || '⭐';
    const chosen = Boolean(r.chosen);
    if (r.doc_id) {
      const allowed = premium || chosen;
      const why = allowed
        ? (chosen ? t('Remove your reaction') : t('React'))
        : t('Custom emoji reactions need Telegram Premium.');
      const tag = allowed ? 'button type="button"' : 'span';
      const attr = allowed ? ` data-react-doc="${r.doc_id}"` : ' aria-disabled="true"';
      // The pill draws the document it stands for, through the same route the
      // message body uses, and keeps the star only until it lands. Before this
      // every custom reaction read as a star, so two of them looked the same.
      const face = `<span class="cemoji" data-doc="${esc(r.doc_id)}">⭐</span>`;
      return `<${tag} class="reaction custom${chosen ? ' mine' : ''}${allowed ? '' : ' locked'}"${attr} title="${esc(why)}">${face} <span>${r.count}</span></${allowed ? 'button' : 'span'}>`;
    }
    if (r.kind === 'paid') {
      // A paid star reaction has a count and no emoji of its own: show the
      // count rather than dropping the row, which is what used to happen.
      return `<span class="reaction paid${chosen ? ' mine' : ''}" title="${esc(t('Paid reaction'))}">⭐ <span>${r.count}</span></span>`;
    }
    return `<button type="button" class="reaction${chosen ? ' mine' : ''}" data-react="${esc(r.emoji)}" title="${chosen ? t('Remove your reaction') : t('React')}">${esc(label)} <span>${r.count}</span></button>`;
  }).join('');
  return `<div class="reactions">${chips}</div>`;
}

// docID stays a string all the way through: a document id is 64-bit and a
// JS number would round it into a different document.
async function toggleReaction(msgID, emoji, chosen, docID = '') {
  try {
    await api('/api/react', { method: 'POST', body: JSON.stringify({ peer: state.active, msg_id: msgID, emoji: chosen ? '' : emoji, doc_id: chosen ? '' : docID }) });
    const m = state.messages.find((x) => x.msg_id === msgID);
    if (m) {
      let list = [];
      try { list = JSON.parse(m.reactions || '[]'); } catch (e) { list = []; }
      if (!Array.isArray(list)) list = [];
      const row = list.find((r) => (docID ? r.doc_id === docID : r.emoji === emoji));
      if (row && row.chosen) {
        row.count -= 1;
        row.chosen = false;
        if (row.count <= 0) list = list.filter((r) => (docID ? r.doc_id !== docID : r.emoji !== emoji));
      } else if (row) {
        row.count += 1;
        row.chosen = true;
      } else {
        list.push(docID ? { doc_id: docID, count: 1, chosen: true } : { emoji, count: 1, chosen: true });
      }
      m.reactions = list.length ? JSON.stringify(list) : '';
      renderMessages();
    }
  } catch (err) {
    toast(err.message, true);
  }
}

function openReactionPicker(msgID) {
  const existing = $('#react-picker');
  if (existing) existing.remove();
  const row = $(`.msg[data-id="${msgID}"]`);
  if (!row) return;
  const picker = document.createElement('div');
  picker.id = 'react-picker';
  picker.className = 'react-picker';
  picker.innerHTML = QUICK_REACTIONS.map((e) => `<button type="button" data-pick="${e}">${e}</button>`).join('');
  row.querySelector('.bubble').appendChild(picker);
  picker.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    const m = state.messages.find((x) => x.msg_id === msgID);
    let chosen = false;
    try {
      const list = JSON.parse((m && m.reactions) || '[]');
      chosen = Array.isArray(list) && list.some((r) => r.emoji === b.dataset.pick && r.chosen);
    } catch (err) { chosen = false; }
    picker.remove();
    toggleReaction(msgID, b.dataset.pick, chosen);
  });
}

// Selection is scoped to one conversation. Hide the composer without clearing
// its draft, reply or edit state, and restore keyboard focus when it ends.
let selectionFocusID = null;
let selectionBusy = null;

function selectableMessage(m) {
  return m && m.peer_key === state.active && Number.isSafeInteger(m.msg_id) &&
    m.msg_id > 0 && !m.pending && !m.failed && !m.deleted;
}

function selectionCheckHTML(m) {
  if (!selectableMessage(m)) return '';
  const content = clipText((m.text || m.media_kind || '').trim(), 100);
  const label = content ? `${t('Select message')}: ${content}` : t('Select message');
  return `<button type="button" class="select-check" role="checkbox" aria-label="${esc(label)}"
    aria-checked="${state.selectMode && state.selection.has(m.msg_id)}"
    tabindex="${state.selectMode && selectionFocusID === m.msg_id ? 0 : -1}"${state.selectMode ? '' : ' hidden'}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg></button>`;
}

function startSelect(msgID) {
  if (state.selectMode || state.searchTarget || !state.messages.some(m => m.msg_id === msgID && selectableMessage(m))) return;
  selectionFocusID = msgID;
  state.selectMode = true;
  state.selection = new Set([msgID]);
  closeEmoji();
  $('#chat-pane').removeAttribute('data-file-drop');
  $('#react-picker')?.remove();
  renderSelection();
  const check = $('#messages .select-check[tabindex="0"]');
  (check || $('#messages')).focus({ preventScroll: true });
}

function stopSelect(restoreFocus = false) {
  const focusedRow = selectionFocusID;
  state.selectMode = false;
  state.selection = new Set();
  selectionFocusID = null;
  renderSelection();
  if (restoreFocus) {
    const row = $(`#messages .msg[data-id="${focusedRow}"]`);
    if (row) row.tabIndex = -1;
    (row || $('#messages')).focus({ preventScroll: true });
  }
}

function syncSelectionRow(row) {
  const check = $('.select-check', row);
  const id = Number(row.dataset.id);
  const selected = Boolean(check && state.selectMode && state.selection.has(id));
  row.classList.toggle('selected', selected);
  $('.bubble', row).inert = state.selectMode;
  if (!check) return;
  check.hidden = !state.selectMode;
  check.tabIndex = state.selectMode && id === selectionFocusID ? 0 : -1;
  check.setAttribute('aria-checked', String(selected));
}

function renderSelection() {
  const bar = $('#sel-bar');
  if (!bar) return;
  $('#chat-pane').classList.toggle('selection-mode', state.selectMode);
  bar.hidden = !state.selectMode;
  const count = state.selection.size;
  const status = t('{count} selected').replace('{count}', new Intl.NumberFormat(dateLocale()).format(count));
  if ($('#sel-count').textContent !== status) $('#sel-count').textContent = status;
  const disabled = !count || state.selection === selectionBusy;
  const deletes = $('#sel-delete');
  const summary = $('summary', deletes);
  if (disabled && deletes.open) deletes.open = false;
  summary.setAttribute('aria-disabled', String(disabled));
  summary.tabIndex = disabled ? -1 : 0;
  $$('button:not([data-sel="cancel"])', bar).forEach(button => { button.disabled = disabled; });
  $$('#messages .msg').forEach(syncSelectionRow);
}

function focusSelectionCheck(check) {
  selectionFocusID = Number(check.closest('.msg').dataset.id);
  const previous = $('#messages .select-check[tabindex="0"]');
  if (previous && previous !== check) previous.tabIndex = -1;
  check.tabIndex = 0;
  check.focus();
}

function toggleSelected(id) {
  if (!state.selectMode || !Number.isSafeInteger(id) || state.selection === selectionBusy) return;
  const check = $(`#messages .msg[data-id="${id}"] .select-check`);
  if (!check) return;
  focusSelectionCheck(check);
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  renderSelection();
}

function bindSelectionHistory() {
  const history = $('#messages');
  history.addEventListener('click', (event) => {
    // Active bubbles are inert. Only a trusted hit on a row or its selection
    // control should escape this guard and reach the normal row handler.
    if (!state.selectMode || (event.isTrusted && !event.target.closest('.bubble, .msg-more'))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  history.addEventListener('keydown', event => {
    if (!state.selectMode || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const checks = $$('.select-check', history);
    const index = checks.indexOf(event.target);
    if (index < 0 && event.target !== history) return;
    const next = event.key === 'Home' || (index < 0 && event.key === 'ArrowDown') ? 0
      : event.key === 'End' || index < 0 ? checks.length - 1
      : Math.min(checks.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)));
    if (!checks[next]) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    focusSelectionCheck(checks[next]);
  }, true);
}

/* A chat row has to answer the same three questions every other client answers:
   who spoke, what they sent, and whether you have something unsent waiting in
   that chat. The cached sender label only helps identify a group message;
   draft contents stay local and out of notifications. */
const PREVIEW_MEDIA = { photo: 'Photo', video: 'Video', voice: 'Voice message',
  audio: 'Audio', sticker: 'Sticker', gif: 'GIF', file: 'File', page: 'Link' };

// A private chat is already named after the person who spoke, so only your own
// message needs a prefix there. A group names its speaker, because one row is
// not one person. A channel post is written by the channel itself, and printing
// the channel's own name inside the channel's own row reads as a mistake.
function previewPrefix(d, m) {
  const kind = folderCategory(d.peer);
  if (kind === 'user') return m.out ? `${t('You')}: ` : '';
  if (kind === 'channel') return '';
  const senderKey = m.sender_key || '';
  if (m.out || (senderKey && senderKey === savedMessagesKey())) return `${t('You')}: `;
  if (!senderKey || senderKey === d.peer.key) return '';
  // A new message may have a different speaker from the cached snapshot.
  const known = state.peers[senderKey];
  const hint = d.speaker?.key === senderKey ? d.speaker : null;
  const who = peerTitle(isDeletedPeer(known) ? known : hint || known);
  return who ? `${who}: ` : '';
}

// Which chats hold an unsent draft. Drafts are stored per peer under a profile
// prefix, so one scan answers for the whole list.
function draftPeerKeys() {
  const found = new Set();
  const marker = profileKey('uno-draft:');
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(marker)) continue;
      if ((localStorage.getItem(key) || '').trim()) found.add(key.slice(marker.length));
    }
  } catch (e) { /* storage can be full or blocked; drafts are best effort */ }
  return found;
}

// Each speaker expires independently. Patch only the affected preview: a
// typing event must not replace hundreds of rows or steal keyboard focus.
// Typing belongs to a conversation and to a speaker inside it. Keyed by the
// speaker alone, a group's typing landed on that person's private-chat row and
// one speaker's cancel cleared another speaker's indicator.
function liveTyping(conversation) {
  const speakers = state.typingPeers.get(conversation);
  if (!speakers || !speakers.size) return '';
  if (speakers.size === 1) return [...speakers.values()][0].label || '';
  return t('several people are typing…');
}

function refreshRowPreview(key) {
  const row = chatMenuRow(key);
  if (!row) return;
  const entry = state.dialogs.find(d => d.peer.key === key);
  if (!entry) return;
  const preview = $('.row-preview', row);
  const typing = liveTyping(key);
  const draft = !!storedDraftFor(key).trim();
  const text = previewOf(entry, { draft, typing, chatList: true });
  if (text !== preview.textContent || preview.classList.contains('draft') !== draft ||
      preview.classList.contains('typing') !== !!typing) {
    preview.textContent = text;
    preview.classList.toggle('typing', !!typing);
    preview.classList.toggle('draft', draft);
    const cached = renderedDialogs.get(row.parentElement.firstElementChild)?.byKey.get(key);
    if (cached?.node === row) Object.assign(cached, { preview: text, draft, typing });
  }
}

function noteTypingPeer(conversation, sender, action) {
  // A private chat may report only the sender, and then the sender is the
  // conversation. That fallback is what the old keying relied on everywhere.
  const chat = conversation || sender;
  if (!chat || !sender) return;
  // Saved Messages is the chat with yourself: no frame can describe anyone
  // typing there, and a stray one must not relabel your own notes.
  if (chat === savedMessagesKey()) return;
  // Even a pending switch that ultimately fails must let a previous timer expire.
  if (action !== 'cancel' && (!signedInAccount() || accountView.changing || draftSignOutPending)) return;
  const peer = state.peers[chat];
  const label = action && !isDeletedPeer(peer) ? typingLabel(action) : '';
  let speakers = state.typingPeers.get(chat);
  if (!speakers) { speakers = new Map(); state.typingPeers.set(chat, speakers); }
  const previous = speakers.get(sender);
  if (previous) clearTimeout(previous.timer);
  if (!label) speakers.delete(sender);
  else {
    const timer = setTimeout(() => noteTypingPeer(chat, sender, 'cancel'), 5000);
    speakers.set(sender, { label, timer });
  }
  if (!speakers.size) state.typingPeers.delete(chat);
  const now = liveTyping(chat);
  if (state.active === chat) $('#chat-sub').textContent = now || peerSubtitle(peerOf(chat));
  refreshRowPreview(chat);
}

function clearTypingConversation(chat) {
  const speakers = state.typingPeers.get(chat);
  if (!speakers) return;
  for (const entry of speakers.values()) clearTimeout(entry.timer);
  state.typingPeers.delete(chat);
  if (state.active === chat) $('#chat-sub').textContent = peerSubtitle(peerOf(chat));
  refreshRowPreview(chat);
}

function clearTypingPeers() {
  for (const chat of [...state.typingPeers.keys()]) clearTypingConversation(chat);
}

function mediaSummaryText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function pollQuestionForPreview(poll) {
  if (!poll) return '';
  const entities = poll.question_entities;
  if (entities != null && entities !== '') {
    try {
      const parsed = JSON.parse(entities);
      if (!Array.isArray(parsed) || parsed.some(e => !e || typeof e.t !== 'string' || e.t === 'spoiler')) return '';
    } catch { return ''; }
  }
  return mediaSummaryText(poll.question);
}

function namedMediaPreview(m) {
  const { media_kind: kind } = m;
  if (kind !== 'geo' && kind !== 'contact' && kind !== 'poll') return '';
  const info = mediaInfoOf(m);
  const available = info.missing !== true;
  let label, detail;
  if (kind === 'geo') {
    label = available && mapPoint(info.location)?.live === true ? 'Live location snapshot' : 'Location';
    detail = available && (mediaSummaryText(info.venue?.title) || mediaSummaryText(info.venue?.address));
  } else if (kind === 'contact') {
    label = 'Contact';
    detail = available && mediaSummaryText(info.contact?.name);
  } else {
    label = 'Poll';
    // A preview is a name, never an account's vote or result count.
    detail = available && pollQuestionForPreview(info.poll);
  }
  return detail ? `${t(label)} · ${detail}` : t(label);
}

function previewOf(d, context = {}) {
  const typing = context.typing ?? '';
  if (typing) return typing;
  const m = d.last;
  if (!m) return context.draft ? t('Draft') : t('No messages yet');
  // The draft marker says the composer is holding something unsent, so it
  // belongs on every preview, a call's included: a row that looks the same with
  // and without an unsent draft hides the draft. The speaker prefix does not
  // belong on a call, because the sentence already says who called whom.
  const marker = context.draft ? `${t('Draft')}: ${t('Not sent')} · ` : '';
  if (m.media_kind === 'service') {
    const info = mediaInfoOf(m);
    if (info.call_direction || info.call_reason || info.video) {
      return marker + [callSentence(info), mediaDuration(info.duration)].filter(Boolean).join(' · ');
    }
  }
  // Only the on-screen row and its hover card omit group speakers.
  // Notification previews retain the account's normal attribution.
  const hideSpeaker = context.chatList && folderCategory(d.peer) === 'group' &&
    document.documentElement.hasAttribute('data-streamer');
  const prefix = marker + (hideSpeaker ? '' : previewPrefix(d, m));
  if (m.media_kind === 'dice') {
    const { game, result } = dicePresentation(m);
    return prefix + `${t(game.label)} · ${result}`;
  }
  // Named media belongs in the chat list, not in a notification preview.
  if (context.chatList === true) {
    const named = namedMediaPreview(m);
    if (named) return prefix + named;
  }
  if (m.media_kind) {
    const named = m.media_kind === 'unsupported' ? unsupportedMediaLabel(m.media_kind, mediaInfoOf(m)) : '';
    const label = named || t(PREVIEW_MEDIA[m.media_kind] || 'Attachment');
    return prefix + (m.text ? `${label} · ${m.text}` : label);
  }
  return prefix + m.text;
}

// Skeleton rows stand in for the chat list while it loads, so the window never
// shows an empty page that looks broken.
/* Marks every chat the tab you are looking at currently shows as read. A tab is
   a filter you are reading, so the action follows it: All clears All, a Telegram
   folder clears that folder, and Archive only clears archived chats when you are
   standing in Archive. The core already has no batch route, so each chat is
   marked through the same call one chat has always used, and the whole action
   stops at the first failure rather than half-marking the list. */
async function markAllReadInTab() {
  const folder = activeTelegramFolder();
  const now = Date.now() / 1000;
  const targets = state.dialogs.filter((d) => matchesFolder(d, folder, now) &&
    (d.dialog.unread > 0 || d.dialog.unread_mark || d.dialog.unread_mentions > 0));
  if (!targets.length) { toast(t('No unread chats in this tab.')); return; }
  const scope = chatMenuScope();
  const current = () => !accountView.changing && state.status?.state === 'ready' && chatMenuScope() === scope;
  const button = $('#btn-mark-all-read');
  const label = button?.getAttribute('aria-label');
  let done = 0;
  try {
    for (const d of targets) {
      // The scope is re-checked before every call, not only at the end: an
      // account switch mid-run would otherwise post the old account's peer
      // keys at the new one.
      if (!current()) return;
      try {
        await api('/api/read', { method: 'POST', body: JSON.stringify({ peer: d.peer.key, max_id: d.dialog.top_message }) });
      } catch (err) {
        // Half-marked and quietly continuing is worse than saying it failed.
        toast(t('Could not mark all chats as read.'), true);
        return;
      }
      done += 1;
      // One request per chat is fine at ten and not at two hundred, so the
      // window keeps painting and the control says where the run is.
      if (button) button.setAttribute('aria-label', t('Marking {done} of {total}').replace('{done}', String(done)).replace('{total}', String(targets.length)));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    if (button && label !== null) button.setAttribute('aria-label', label);
  }
  if (done === targets.length) {
    toast(targets.length === 1 ? t('Marked 1 chat as read.') : t('Marked {n} chats as read.').replace('{n}', String(targets.length)));
  }
  await fetchDialogSnapshot(current);
}

// Custom folders can include archived pins even outside Archive.
function canMoveChat(row, inArchive) {
  // A row with no dialog behind it has nothing to move, and "Archive all" must
  // not offer to move it.
  if (row.virtual) return false;
  return row.peer?.key && (row.dialog.folder === 1) === inArchive;
}

/* Archives or unarchives every chat the view you are standing in shows. The
   archive is a place, so the action follows it: the chat list archives, the
   Archive unarchives. The core has no batch route, so each chat goes through
   the same call the row button and the menu use, and the run stops at the first
   refusal rather than half-moving the list and calling it done. */
let archiveAllRunning = false;
async function archiveAllInView() {
  // A second press while the run is out would start a second loop over the same
  // chats, and the two would post each other's peers and report each other's
  // counts. One run at a time, whatever the pointer does.
  if (archiveAllRunning) return;
  const inArchive = state.folder === 'archive';
  const action = inArchive ? 'unarchive' : 'archive';
  const scope = chatMenuScope();
  const current = () => !accountView.changing && state.status?.state === 'ready' && chatMenuScope() === scope;
  if (!current()) return;
  const { rows } = folderRows(activeTelegramFolder(), Date.now() / 1000, state.folder);
  const targets = rows.filter((row) => canMoveChat(row, inArchive));
  if (!targets.length) {
    toast(t(inArchive ? 'Nothing to unarchive.' : 'Nothing to archive.'));
    return;
  }
  const question = targets.length === 1
    ? t(inArchive ? 'Unarchive 1 chat?' : 'Archive 1 chat?')
    : t(inArchive ? 'Unarchive all {n} chats?' : 'Archive all {n} chats?').replace('{n}', String(targets.length));
  if (!confirm(question) || !current()) return;
  const button = $('#archive-all');
  archiveAllRunning = true;
  button?.setAttribute('aria-busy', 'true');
  button?.setAttribute('aria-disabled', 'true');
  let done = 0;
  try {
    for (const d of targets) {
      // Re-checked before every call: an account switch mid-run would otherwise
      // post the old account's peer keys at the new one.
      if (!current()) return;
      try {
        const result = await api('/api/dialog/action', {
          method: 'POST',
          body: JSON.stringify({ peer: d.peer.key, action }),
        });
        if (!current()) return;
        if (result?.ok !== true) throw new Error('action not confirmed');
      } catch (err) {
        if (!current()) return;
        // The count that did move belongs in the sentence: the list shows what
        // is left, and only this can say how much of the run landed.
        toast(done
          ? t(inArchive ? 'Could not unarchive all chats. {n} moved.' : 'Could not archive all chats. {n} moved.').replace('{n}', String(done))
          : t(inArchive ? 'Could not unarchive all chats.' : 'Could not archive all chats.'), true);
        break;
      }
      done += 1;
      // The list moves as it goes: a bulk action that shows nothing until the
      // end reads as a hang on a long list.
      const shown = state.dialogs.find((row) => row.peer.key === d.peer.key);
      if (shown) shown.dialog.folder = action === 'archive' ? 1 : 0;
      renderDialogs();
      if (button) button.setAttribute('aria-label', t('Moving {done} of {total}').replace('{done}', String(done)).replace('{total}', String(targets.length)));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    archiveAllRunning = false;
    button?.removeAttribute('aria-busy');
    button?.removeAttribute('aria-disabled');
    if (button) button.setAttribute('aria-label', button.title);
  }
  if (!current()) return;
  if (done === targets.length) {
    const one = done === 1;
    const said = inArchive
      ? (one ? 'Unarchived 1 chat.' : 'Unarchived {n} chats.')
      : (one ? 'Archived 1 chat.' : 'Archived {n} chats.');
    toast(t(said).replace('{n}', String(done)));
  }
  await fetchDialogSnapshot(current);
}

function renderSkeletons(count = 9) {
  listAvatars.disconnect();
  const list = $('#chatlist');
  list.innerHTML = Array.from({ length: count }, () => `<div class="row skel-row">
      <div class="skel skel-avatar"></div>
      <div class="row-main">
        <div class="skel skel-line w60"></div>
        <div class="skel skel-line w90"></div>
      </div>
    </div>`).join('');
}

// Only fetch photos near the list viewport. The account and header still
// hydrate immediately, even when their row is well outside the window.
const listAvatars = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting && target.isConnected) continue;
    listAvatars.unobserve(target);
    if (target.isConnected) hydrateAvatar(target);
  }
}, { root: $('#chatlist'), rootMargin: '800px 0px' });

// Keep the displayed values rather than references to mutable dialog objects.
// Taking the DOM out of the list also retires its account-specific snapshot.
const renderedDialogs = new WeakMap();

function markSelectedChat(snapshot, row) {
  const old = snapshot.selected;
  if (old === row) return;
  old?.classList.remove('active');
  old?.removeAttribute('aria-current');
  row?.classList.add('active');
  row?.setAttribute('aria-current', 'true');
  snapshot.selected = row;
}

function markChatTabStop(snapshot, row) {
  if (snapshot.tab === row) return;
  if (snapshot.tab) snapshot.tab.tabIndex = -1;
  row.tabIndex = 0;
  snapshot.tab = row;
}

// A click or Enter on an existing row changes only selection. Snapshots,
// folder changes and programmatic opens still reconcile the full list.
function selectExistingChat(row) {
  if (!row || !row.isConnected || accountView.changing) return false;
  const snapshot = renderedDialogs.get($('#chatlist').firstElementChild);
  if (!snapshot?.account || snapshot.account !== signedInAccount() || snapshot.scope !== chatMenuScope() ||
      snapshot.day !== new Date().toDateString() || snapshot.folder !== state.folder ||
      snapshot.byKey.get(state.active)?.node !== row) return false;
  markSelectedChat(snapshot, row);
  markChatTabStop(snapshot, row);
  state.chatFocus = state.active;
  return true;
}

function renderDialogs() {
  const list = $('#chatlist');
  syncStoryShelfFolder();
  const focused = document.activeElement?.closest('#chatlist .row[data-peer]');
  if (!validFolderMenuTarget(folderMenuTarget)) closeFolderMenu();
  renderFolderChips();
  refreshFolderPreview();
  // The archive is a place you visit and leave: the header names where you
  // are and the back button returns to the main list.
  const inArchive = state.folder === 'archive';
  const titleEl = $('#list-title-text');
  const heading = inArchive ? t('Archive') : t('Chats');
  if (titleEl.textContent !== heading) titleEl.textContent = heading;
  const count = state.dialogs.reduce((n, d) => n + Number(d.dialog.folder === 1), 0);
  $('#open-archive').hidden = inArchive || !count;
  const total = new Intl.NumberFormat(document.documentElement.lang || 'en').format(count);
  if ($('#archive-count').textContent !== total) $('#archive-count').textContent = total;
  const back = $('#archive-back');
  if (back) {
    back.hidden = !inArchive;
    back.querySelector('svg')?.setAttribute('aria-hidden', 'true');
  }
  const folder = activeTelegramFolder();
  const now = Date.now() / 1000;
  const { rows, pins } = folderRows(folder, now, state.folder);
  // Telegram keeps Saved Messages at the top of the list, and it has no order
  // of its own to sort by: it is drawn above the chats that do, below the pinned
  // ones. So no pinned chat moves and no chat takes a pin slot - it is not part
  // of the ordering, it sits above it. A custom folder, the unread tab and the
  // archive never receive it: the account menu is the reachable path there, and
  // it stays.
  const virtual = virtualSavedMessagesRow();
  if (virtual) {
    const firstUnpinned = rows.findIndex((d) => !d.dialog.pinned);
    rows.splice(firstUnpinned < 0 ? rows.length : firstUnpinned, 0, virtual);
  }
  // One control, two meanings, and the meaning is said before it is pressed:
  // the chat list archives, the Archive unarchives. It is hidden when there is
  // nothing for it to move, so it never offers an action with no target.
  const bulk = $('#archive-all');
  if (bulk) {
    const label = inArchive ? 'Unarchive all' : 'Archive all chats';
    bulk.hidden = !rows.some((row) => canMoveChat(row, inArchive));
    bulk.title = t(label);
    bulk.setAttribute('aria-label', t(label));
  }
  if (!rows.length) {
    listAvatars.disconnect();
    closeChatRowMenu();
    const label = folder ? 'No chats match this folder.'
      : state.folder === 'archive' ? 'No archived chats.'
      : state.folder === 'unread' ? 'Nothing unread.'
      : state.folder === 'groups' ? 'No groups here yet.'
      : state.folder === 'channels' ? 'No channels here yet.'
      : 'No chats here yet.';
    list.innerHTML = `<div class="hit-empty">${esc(t(label))}</div>`;
    return;
  }
  const available = (key) => rows.some((d) => d.peer.key === key);
  if (chatMenuTarget && (!available(chatMenuTarget.peer) || chatMenuTarget.scope !== chatMenuScope())) closeChatRowMenu();
  const tabKey = [focused?.dataset.peer, state.chatFocus, state.active].find(available) || rows[0].peer.key;
  const account = signedInAccount(), scope = chatMenuScope();
  const previous = renderedDialogs.get(list.firstElementChild);
  const day = new Date().toDateString();
  const reuse = account && !accountView.changing && previous?.account === account &&
    previous.scope === scope && previous.day === day && previous.folder === state.folder;
  const byKey = new Map(), formats = {}, drafts = draftPeerKeys();
  const changed = [];
  for (const d of rows) {
    const key = d.peer.key;
    const old = reuse && previous.byKey.get(key);
    const typing = liveTyping(key), draft = drafts.has(key);
    const isMuted = chatMenuMuted(d, now);
    const pinned = folder ? pins.has(key) : d.dialog.pinned;
    const preview = previewOf(d, { draft, typing, chatList: true });
    const title = peerTitle(d.peer);
    const archived = d.dialog.folder === 1;
    const deleted = isDeletedPeer(d.peer);
    const { unread, unread_mark, unread_mentions } = d.dialog;
    const ts = d.last?.ts;
    if (old && old.title === title && old.deleted === deleted && old.verified === d.peer.verified &&
        old.isMuted === isMuted && old.pinned === pinned && old.archived === archived &&
        old.unread === unread && old.unread_mark === unread_mark && old.unread_mentions === unread_mentions &&
        old.ts === ts && old.typing === typing && old.draft === draft && old.preview === preview &&
        old.virtual === (d.virtual === true)) {
      byKey.set(key, old);
      continue;
    }
    const item = { title, deleted, verified: d.peer.verified, isMuted, pinned, archived,
      unread, unread_mark, unread_mentions, ts, typing, draft, preview, virtual: d.virtual === true, node: null };
    byKey.set(key, item);
    const mention = d.dialog.unread_mentions > 0
      ? `<span class="badge mention" role="img" aria-label="${esc(t('You were mentioned'))}">@</span>` : '';
    const count = d.dialog.unread > 0
      ? `<span class="badge${isMuted ? ' muted' : ''}">${d.dialog.unread > 99 ? '99+' : d.dialog.unread}</span>`
      : d.dialog.unread_mark
        ? `<span class="row-dot" role="img" aria-label="${esc(t('Marked as unread'))}"></span>`
        : '';
    const badge = mention && count ? `<span class="row-badges">${mention}${count}</span>` : mention || count;
    const pin = pinned ? `<svg class="pin" viewBox="0 0 24 24"><path d="M12 3v9"/><path d="M8 12h8l-1 4H9z"/><path d="M12 16v5"/></svg>` : '';
    const muted = isMuted ? `<svg class="muted-icon" viewBox="0 0 24 24" role="img" aria-label="${esc(t('Muted'))}"><path d="M6 9v3l-2 3h12l2-3V9a6 6 0 0 0-12 0z"/><path d="M10 19a2 2 0 0 0 4 0M4 4l16 16"/></svg>` : '';
    const verified = d.peer.verified && !isDeletedPeer(d.peer) ? `<svg class="verified" viewBox="0 0 24 24"><path d="m5 13 4 4L19 7"/></svg>` : '';
    // A one-click way to tidy a chat into or out of the archive, beside the
    // context menu action. Hover-only on pointers, always visible on touch.
    const archiveAction = archived ? 'unarchive' : 'archive';
    // The button carries no peer of its own: the row it lives in is the one
    // peer-bearing element, so a selector for a chat still finds one element.
    const archiveBtn = d.virtual ? '' : `<button type="button" class="row-archive" data-row-archive="${archiveAction}"
      title="${esc(t(archived ? 'Unarchive chat' : 'Archive chat'))}" aria-label="${esc(t(archived ? 'Unarchive chat' : 'Archive chat'))}"
      aria-pressed="${archived}">
      <svg viewBox="0 0 24 24" aria-hidden="true">${chatMenuIcons[archiveAction]}</svg>
    </button>`;
    // There is no dialog behind the virtual row, so there is no menu to open:
    // pin, mute, archive and delete all arrive with the real one.
    const menuAttrs = d.virtual ? '' :
      ` aria-haspopup="menu" aria-controls="chat-row-menu"${chatMenuTarget?.peer === d.peer.key ? ' aria-expanded="true"' : ''}`;
    changed.push({ item, html: `<div class="row${isMuted ? ' muted' : ''}" data-peer="${esc(d.peer.key)}" role="button" tabindex="-1"${menuAttrs}>
      ${d.peer.key === savedMessagesKey() ? savedChatAvatarHTML() : avatarHTML(d.peer.key, peerTitle(d.peer))}
      <div class="row-main">
        <div class="row-top"><span class="row-name">${esc(peerTitle(d.peer, t('Unnamed')))}</span>${verified}${pin}${muted}</div>
        <div class="row-preview${typing ? ' typing' : ''}${draft ? ' draft' : ''}">${esc(preview)}</div>
      </div>
      <div class="row-meta"><span class="row-time">${d.last ? rowTime(d.last.ts, formats) : ''}${archiveBtn}</span>${badge}</div>
    </div>` });
  }
  if (!reuse) {
    listAvatars.disconnect();
    list.replaceChildren();
  } else {
    for (const [key, old] of previous.byKey) {
      if (byKey.get(key) === old) continue;
      const face = old.node.querySelector('[data-avatar]');
      if (face) listAvatars.unobserve(face);
      old.node.remove();
    }
  }
  if (changed.length) {
    const template = document.createElement('template');
    template.innerHTML = changed.map(c => c.html).join('');
    const nodes = Array.from(template.content.children);
    changed.forEach(({ item }, index) => {
      item.node = nodes[index];
      const face = item.node.querySelector('[data-avatar]');
      if (face) listAvatars.observe(face);
    });
    if (!reuse) list.append(template.content);
  }
  // Move only rows that changed position. In particular an unread badge
  // on one conversation must leave other rows, focus and avatars intact.
  if (reuse) {
    let next = list.firstElementChild;
    for (const { node } of byKey.values()) {
      if (node !== next) list.insertBefore(node, next);
      else next = next.nextElementSibling;
    }
  }
  const snapshot = { account, scope, folder: state.folder, day, byKey,
    selected: previous?.selected, tab: previous?.tab };
  renderedDialogs.set(list.firstElementChild, snapshot);
  // The first time real rows are on screen, record when that happened. This is
  // the number the start-up assertion reads: it is measured in the page, where
  // the person's wait actually is, and not from the outside where the window
  // appearing says nothing about what is painted inside it. The rows are part
  // of the condition, not just the call: a render with no dialogs paints an
  // empty list, and recording that moment would understate the wait this
  // number is meant to bound.
  if (!window.__unoFirstPaintMs && state.dialogs.length) {
    window.__unoFirstPaintMs = Math.round(performance.now());
    document.documentElement.dataset.firstPaintMs = String(window.__unoFirstPaintMs);
  }
  markSelectedChat(snapshot, byKey.get(state.active)?.node);
  const tab = byKey.get(tabKey).node;
  markChatTabStop(snapshot, tab);
  if (focused && !focused.contains(document.activeElement)) tab.focus({ preventScroll: true });
}

// A hover card for a chat row: the five facts the list already holds, so that
// resting on a row tells you what the row is without opening it. Nothing here
// asks the core for anything - a hover that costs a request is worse than no
// card on a slow connection, and the list already has the last message, its
// time, the unread count and the mute state.
function chatHoverHTML(d) {
  const unread = Number(d.dialog?.unread) || 0;
  const muted = chatMenuMuted(d);
  const last = d.last;
  const rows = [
    `<div class="chat-hover-title">${esc(peerTitle(d.peer, t('Unnamed')))}</div>`,
    `<div class="chat-hover-preview">${esc(previewOf(d, { draft: !!storedDraftFor(d.peer.key).trim(), chatList: true }))}</div>`,
  ];
  const facts = [];
  if (last) facts.push(`<span class="chat-hover-time">${esc(rowTime(last.ts))}</span>`);
  facts.push(`<span class="chat-hover-unread">${esc(unread > 0 ? t('{count} unread').replace('{count}', String(unread)) : t('No unread'))}</span>`);
  facts.push(`<span class="chat-hover-muted">${esc(muted ? t('Muted') : t('Not muted'))}</span>`);
  rows.push(`<div class="chat-hover-facts">${facts.join('')}</div>`);
  return rows.join('');
}

function showChatHover(row) {
  const card = $('#chat-hover');
  const key = row?.dataset.peer;
  const dialog = key
    ? (state.dialogs.find((d) => d.peer.key === key) ||
      (key === savedMessagesKey() ? virtualSavedMessagesRow() : null))
    : null;
  if (!card || !dialog) return hideChatHover();
  card.innerHTML = chatHoverHTML(dialog);
  card.hidden = false;
  const box = row.getBoundingClientRect();
  const size = card.getBoundingClientRect();
  // Beside the row, inside the window: above it when there is no room below.
  const left = Math.min(box.right + 12, window.innerWidth - size.width - 12);
  const top = Math.min(Math.max(12, box.top), Math.max(12, window.innerHeight - size.height - 12));
  card.style.left = `${Math.max(12, left)}px`;
  card.style.top = `${top}px`;
}

function hideChatHover() {
  const card = $('#chat-hover');
  if (card) card.hidden = true;
}

// A name folded for type-ahead: case and accents both stop mattering, so "e"
// reaches "Ecole" and "École" alike, which is what a person typing expects.
function foldForTypeAhead(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function bindChatList() {
  const list = $('#chatlist');
  const rowOf = (target) => target.closest('.row[data-peer]');
  const openRow = (row) => openPeer(row.dataset.peer, 0, null, { sourceRow: row });
  // Type-ahead keeps its own little state: the letters so far and when the last
  // one arrived. A pause starts a new search rather than extending the old one.
  const typeAhead = { text: '', at: 0 };
  list.addEventListener('click', (event) => {
    // The archive button is a row action, not a way into the chat.
    const archive = event.target.closest('[data-row-archive]');
    if (archive) {
      event.preventDefault();
      event.stopPropagation();
      const peer = rowOf(archive)?.dataset.peer;
      void runArchive({ peer, scope: chatMenuScope() }, archive.dataset.rowArchive, archive);
      return;
    }
    const row = rowOf(event.target);
    if (row) openRow(row);
  });
  // Pointer only: a keyboard user has the row's own name and preview already,
  // and a card that appears without a pointer would cover what they are reading.
  // Capture also receives enter/leave for every child. Only the row crossing
  // needs a card and the layout measurements to position it.
  list.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'touch' && event.target.matches('.row[data-peer]')) showChatHover(event.target);
  }, true);
  list.addEventListener('pointerleave', (event) => {
    if (event.target.matches('.row[data-peer]')) hideChatHover();
  }, true);
  list.addEventListener('scroll', hideChatHover, { passive: true });
  // Swipe a chat row to archive it, the way a phone does it. A mouse keeps the
  // context menu and the archive button, so only a finger or a pen starts one -
  // a drag with a mouse is a selection gesture, not an archive.
  let swipe = null;
  const swipeLimit = 84;
  const resetSwipeRow = (row) => {
    row.style.transform = '';
    row.classList.remove('swiping');
  };
  list.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' || event.button !== 0) return;
    const row = rowOf(event.target);
    const archive = row?.querySelector('[data-row-archive="archive"]');
    // Eligibility belongs to the row at pointerdown, not to a dialog that may
    // replace the Saved Messages placeholder before the finger lifts.
    if (!archive || event.target.closest('[data-row-archive]')) return;
    // One gesture at a time. A second finger landing while a swipe is in flight
    // is ignored rather than taking over: a stray contact must not be able to
    // archive a row the first one never touched.
    if (swipe) return;
    swipe = {
      row, peer: row.dataset.peer, scope: chatMenuScope(), id: event.pointerId,
      x: event.clientX, y: event.clientY, dx: 0, moved: false,
    };
  });
  list.addEventListener('pointermove', (event) => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    // A vertical drag is the list scrolling, not a row moving. A diagonal start
    // may already have moved the row a few pixels, so it is put back rather than
    // left hanging off its place.
    if (!swipe.moved && Math.abs(dy) > Math.abs(dx)) {
      resetSwipeRow(swipe.row);
      swipe = null;
      return;
    }
    if (dx > 0) { resetSwipeRow(swipe.row); swipe.dx = 0; return; }
    if (Math.abs(dx) > 6) swipe.moved = true;
    swipe.dx = Math.max(dx, -swipeLimit * 1.6);
    swipe.row.style.transform = `translateX(${swipe.dx}px)`;
    swipe.row.classList.toggle('swiping', swipe.moved);
  });
  const endSwipe = (event) => {
    if (!swipe || (event.pointerId !== undefined && event.pointerId !== swipe.id)) return;
    const { row, peer, dx, moved, scope } = swipe;
    swipe = null;
    resetSwipeRow(row);
    if (event.type === 'pointercancel' || !moved || dx > -swipeLimit) return;
    // The gesture belongs to the row and the account it started on: a switch
    // mid-swipe must not archive a chat in the account now on screen.
    if (!scope || chatMenuScope() !== scope) return;
    // The archive button on the row is the control, so the same scope and the
    // same call apply: a swipe is a second way to press it, not a second path.
    void runArchive({ peer, scope }, 'archive', row.querySelector('[data-row-archive]'));
  };
  list.addEventListener('pointerup', endSwipe);
  list.addEventListener('pointercancel', endSwipe);
  list.addEventListener('focusin', (event) => {
    const row = rowOf(event.target);
    if (!row) return;
    state.chatFocus = row.dataset.peer;
    const snapshot = renderedDialogs.get(list.firstElementChild);
    if (snapshot) markChatTabStop(snapshot, row);
  });
  list.addEventListener('keydown', (event) => {
    const row = rowOf(event.target);
    if (!row || event.altKey || event.ctrlKey || event.metaKey) return;
    // Shift is a modifier for arrows and a capital letter for typing: a name
    // starting with "H" needs the same key as one starting with "h".
    if (event.shiftKey && event.key.length !== 1) return;
    // An IME composition is the user building a character, not choosing a chat.
    if (event.isComposing) return;
    // A row action is a control of its own: Enter or Space on the archive
    // button belongs to the button, not to the row it sits in. Without this the
    // row's own activation swallowed it and opened the chat instead.
    if (event.target.closest('[data-row-archive]')) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) openRow(row);
      return;
    }
    // Type-ahead, the way a desktop chat list has always worked: typing letters
    // moves to the next chat whose name starts with them. The letters accumulate
    // for a moment so "ha" is one jump rather than two, and the same letter
    // pressed again walks the chats that share it instead of sitting on the
    // first match.
    if (event.key.length === 1) {
      const at = Date.now();
      const fresh = at - typeAhead.at > 900;
      typeAhead.text = fresh ? event.key : typeAhead.text + event.key;
      typeAhead.at = at;
      const cycling = !fresh && typeAhead.text.length === 2
        && typeAhead.text[0].toLowerCase() === typeAhead.text[1].toLowerCase();
      const needle = foldForTypeAhead(cycling ? typeAhead.text[0] : typeAhead.text);
      const rows = $$('.row[data-peer]', list);
      const names = rows.map((r) => foldForTypeAhead($('.row-name', r)?.textContent));
      const start = Math.max(0, rows.indexOf(row));
      let found = -1;
      for (let step = cycling ? 1 : 0; step < rows.length + 1; step += 1) {
        const idx = (start + step) % rows.length;
        if (names[idx].startsWith(needle)) { found = idx; break; }
      }
      event.preventDefault();
      if (found >= 0) rows[found].focus();
      return;
    }
    let next = row;
    switch (event.key) {
      case 'ArrowUp': next = row.previousElementSibling; break;
      case 'ArrowDown': next = row.nextElementSibling; break;
      case 'Home': next = list.firstElementChild; break;
      case 'End': next = list.lastElementChild; break;
      case 'PageUp':
      case 'PageDown': {
        // Leave one row of overlap. Only page keys need a layout measurement.
        const height = list.firstElementChild.getBoundingClientRect().height || 72;
        const step = Math.max(1, Math.floor(list.clientHeight / height) - 1);
        const direction = event.key === 'PageUp' ? 'previousElementSibling' : 'nextElementSibling';
        for (let i = 0; i < step && next[direction]; i++) next = next[direction];
        break;
      }
      default: return;
    }
    event.preventDefault();
    next?.focus();
  });
}

/* ---------- chat row context menu ---------- */

const chatMenuLabels = {
  open: 'Open chat', mark_read: 'Mark as read', mark_unread: 'Mark as unread',
  archive: 'Archive chat', unarchive: 'Unarchive chat', pin: 'Pin chat', unpin: 'Unpin chat',
  mute: 'Mute notifications', unmute: 'Unmute notifications', copy_username: 'Copy username',
  view_profile: 'View chat profile', clear_history: 'Clear history', delete: 'Delete chat', leave: 'Leave channel',
};
const chatMenuIcons = {
  open: '<path d="M20 11a7 7 0 0 1-10 6l-5 2 1-5a7 7 0 1 1 14-3z"/>',
  mark_read: '<path d="m5 12 4 4 10-10"/>',
  mark_unread: '<rect x="4" y="6" width="16" height="12" rx="2"/><path d="m4 8 8 6 8-6"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9m-9 4h4"/>',
  unarchive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9m-10 5 3-3 3 3m-3-3v6"/>',
  pin: '<path d="M7 4h10l-2 5 2 4v2H7v-2l2-4-2-5zm5 11v5"/>',
  unpin: '<path d="m4 4 16 16M9 4h8l-2 5 2 4m-5 2v5M7 15v-2l2-4"/>',
  mute: '<path d="M18 8a6 6 0 0 0-9.3-5M6 9v3l-2 3h11m3-2 2 2M10 19a2 2 0 0 0 4 0"/><path d="m3 3 18 18"/>',
  unmute: '<path d="M6 9v3l-2 3h12l2-3V9a6 6 0 0 0-12 0z"/><path d="M10 19a2 2 0 0 0 4 0M18 4l3 3m0-3-3 3"/>',
  copy_username: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  view_profile: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>',
  clear_history: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="m10 11 4 4m0-4-4 4"/>',
  delete: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  leave: '<path d="M10 5H5v14h5M14 8l4 4-4 4m4-4H9"/>',
};
let chatMenuTarget = null;
const pendingChatMenuActions = new Set();
const pendingChatMenuConfirm = new Map();

function chatMenuScope() {
  return accountView.snapshot?.scope || signedInAccount() || '';
}

function chatMenuRow(peer) {
  return renderedDialogs.get($('#chatlist').firstElementChild)?.byKey.get(peer)?.node;
}

function closeChatRowMenu(restore = false) {
  if (!chatMenuTarget) return;
  const target = chatMenuTarget;
  chatMenuTarget = null;
  $('#chat-row-menu').hidden = true;
  const row = chatMenuRow(target.peer);
  row?.removeAttribute('aria-expanded');
  if (restore && chatMenuScope() === target.scope) row?.focus({ preventScroll: true });
}

function chatMenuMuted(dialog, now = Date.now() / 1000) {
  const until = dialog.dialog.mute_until ?? state.chatFolders.mute_default?.[folderCategory(dialog.peer)];
  return typeof until === 'number' && until > now;
}

/* Messages arriving in a chat you are not reading. Everything here is a decision
   with a reason: an edited message is not new news, a message you sent is not
   news at all, and a muted chat has already been told not to tell you. The list
   is capped, because a notification centre that never ends is just another
   inbox. */
const MAX_NOTIFICATIONS = 30;
// Keep new message previews inside Uno until Windows notification cleanup and
// preview controls are verified. This does not withdraw previously shown toasts.
const NATIVE_NOTIFICATION_PREVIEWS_ENABLED = false;

function chatIsMuted(peerKey) {
  const entry = state.dialogs.find((d) => d.peer.key === peerKey);
  return entry ? chatMenuMuted(entry) : false;
}

// Telegram sign-out can return to login in this same document. The hidden
// dialog also retains its old text until its children are removed.
function retireNotifications() {
  // Sign-out and an account switch take every toast with them: a click on one
  // would otherwise open a chat under the account that signed in next.
  withdrawShellToasts();
  state.notifications = [];
  state.hiddenTimedServices.clear();
  closeNotifications();
  $('#notifications-list').replaceChildren();
  $('#notifications-clear').hidden = true;
  renderNotificationBadge();
}

// With more than one account signed in, two chats can share a name, so the
// notification says which account it belongs to. With one account that is noise.
function notificationAccountName() {
  const profiles = (accountView.snapshot?.profiles || []).filter((p) => /^(primary|[a-f0-9]{32})$/.test(p?.id || ''));
  if (profiles.length < 2) return '';
  const active = profiles.find((p) => p.id === accountView.snapshot.active);
  const self = signedInAccount() && state.status?.self;
  const name = (self && [self.first_name, self.last_name].filter(Boolean).join(' '))
    || (typeof active?.label === 'string' ? active.label.trim() : '');
  return name || t('Account');
}

function notifyOfMessage(msg) {
  if (!signedInAccount() || accountView.changing || draftSignOutPending) return false;
  if (!msg || msg.out || msg.peer_key === state.active) return false;
  if (chatIsMuted(msg.peer_key)) return false;
  const entry = state.dialogs.find((d) => d.peer.key === msg.peer_key);
  const preview = previewOf({ peer: entry?.peer || {}, last: msg });
  const account = notificationAccountName();
  const notification = {
    peer_key: msg.peer_key, msg_id: msg.msg_id, ts: msg.ts,
    title: peerTitle(entry?.peer, t('Unnamed')),
    account,
    service: msg.media_kind === 'service',
    // The account that received it. A row is not transferable between accounts:
    // the same peer key means a different chat under a different login.
    owner: signedInAccount(),
    preview,
  };
  state.notifications.unshift(notification);
  if (state.notifications.length > MAX_NOTIFICATIONS) state.notifications.length = MAX_NOTIFICATIONS;
  renderNotificationBadge();
  // A service action can prove it was timed only on a later copy. Keep
  // this reversible in-app; a Windows toast cannot be taken back reliably.
  if (!notification.service) notifyShell(notification);
  return true;
}

// The desktop shell shows a toast for what this page already decided is news.
// Nothing here decides anything, and the payload carries the owning account so
// an activation can be checked exactly like a click in the panel.
function notifyShell(notification) {
  if (!NATIVE_NOTIFICATION_PREVIEWS_ENABLED || !useBridge()) return;
  try {
    window.ipc.postMessage(JSON.stringify({
      id: 0,
      path: '/__shell/notify',
      method: 'POST',
      account_scope: '',
      body: {
        title: notification.title,
        preview: notification.preview,
        account: notification.account,
        owner: notification.owner,
        peer: notification.peer_key,
        msg_id: notification.msg_id,
      },
      token: BRIDGE_TOKEN,
    }));
  } catch (err) {
    // A toast that cannot be shown must never break the bell that recorded it.
  }
}

// Windows keeps a toast in Notification Center after this process drops the
// object, so the two ends of a toast's life are told to the shell explicitly:
// one chat when its message is read, every chat when the account goes away.
function withdrawShellToast(peerKey, msgID) {
  if (!useBridge() || !peerKey) return;
  const owner = signedInAccount();
  if (!owner || !Number.isSafeInteger(msgID) || msgID <= 0) return;
  // A withdrawal the shell refuses leaves the notification on screen, where it
  // can be clicked later, so the refusal is said once instead of being dropped
  // on the floor. The shell only removes a toast whose own message is at or
  // below this cursor and whose account is this one.
  requestToastWithdrawal({ peer: peerKey, owner, msg_id: msgID }, `${owner}/${peerKey}`);
}

function requestToastWithdrawal(body, key) {
  bridge.request('/__shell/unnotify', 'POST', body, undefined, 5000)
    .then(result => {
      if (result?.ok !== true) throw new Error('Windows did not confirm notification removal');
    })
    .catch(() => {
      if (state.toastWithdrawFailures.has(key)) return;
      state.toastWithdrawFailures.add(key);
      toast(t('Could not remove that notification from Windows.'), true);
    });
}

function withdrawShellToasts() {
  if (useBridge()) requestToastWithdrawal({ all: true }, 'all');
}

let startupToast = null;
let toastStartupPending = true;

// A toast belongs to the account that received it, the same rule the panel's
// click path applies. The launch is JSON, so a peer key cannot be split into the
// wrong fields, and it has to be a peer key before anything is opened: a wrong
// key is a wrong chat.
window.__unoToastActivated = (launch) => {
  let toast;
  try {
    toast = JSON.parse(String(launch || ''));
  } catch (err) {
    return;
  }
  const peer = typeof toast?.peer === 'string' ? toast.peer : '';
  const msgId = Number(toast?.msg_id) || 0;
  const owner = typeof toast?.owner === 'string' ? toast.owner : '';
  if (!/^(user|chat|channel):[1-9][0-9]*$/.test(peer) || !Number.isSafeInteger(msgId) || msgId <= 0 || !owner) return;
  if (toastStartupPending) {
    // The callback is installed before the core reports which account is open.
    // Keep just the newest click; don't replay it after a failed or changed sign-in.
    startupToast = { peer, msg_id: msgId, owner, expires: Date.now() + 30000 };
    return;
  }
  if (owner !== signedInAccount()) return;
  // A switch in flight means the session is moving: the peer this toast names
  // belongs to the account on the way out, and the one arriving has its own
  // chat under the same key.
  if (accountView.changing) return;
  void openPeer(peer, msgId);
};

function renderNotificationBadge() {
  const button = $('#btn-notifications');
  const badge = $('#notif-count');
  if (!button || !badge) return;
  const count = state.notifications.length;
  badge.hidden = count === 0;
  badge.textContent = count > 99 ? '99+' : String(count);
  button.setAttribute('aria-label', count
    ? t('{count} new messages').replace('{count}', count)
    : t('Notifications'));
}

function openNotifications() {
  const list = $('#notifications-list');
  list.innerHTML = state.notifications.length
    ? state.notifications.map((n, i) => `<button type="button" class="notification-row" data-index="${i}" data-peer="${esc(n.peer_key)}" data-msg-id="${esc(String(n.msg_id))}">
        <span class="notification-title">${esc(n.title)}${n.account ? `<span class="notification-account">${esc(n.account)}</span>` : ''}</span>
        <span class="notification-preview">${esc(n.preview)}</span>
        <bdi class="notification-time">${esc(timeOf(n.ts))}</bdi>
      </button>`).join('')
    : `<div class="hit-empty">${esc(t('No new notifications.'))}</div>`;
  $('#notifications-clear').hidden = state.notifications.length === 0;
  const dialog = $('#notifications');
  if (!dialog.open) dialog.showModal();
  $('#notifications-close').focus({ preventScroll: true });
}

function closeNotifications(restore = false) {
  const dialog = $('#notifications');
  if (!dialog.open) return;
  dialog.close();
  if (restore) $('#btn-notifications').focus({ preventScroll: true });
}

// Opening a chat is the end of needing to be told about it.
function dropNotificationsFor(peerKey) {
  // Only the panel row goes here. Opening a chat is navigation, not proof that
  // anything was read: a failed load or a cached-link visit would otherwise
  // withdraw the toast for a message nobody has seen. The toast follows the
  // confirmed read cursor in the dialog_meta path.
  const before = state.notifications.length;
  state.notifications = state.notifications.filter((n) => n.peer_key !== peerKey);
  if (state.notifications.length !== before) renderNotificationBadge();
}

function bindNotifications() {
  $('#btn-notifications').addEventListener('click', openNotifications);
  $('#notifications-close').addEventListener('click', () => closeNotifications(true));
  $('#notifications-clear').addEventListener('click', () => {
    // Emptying the panel means the same thing for the ones Windows is holding,
    // one message at a time: a newer arrival in the same chat keeps its toast.
    for (const n of state.notifications.slice()) withdrawShellToast(n.peer_key, n.msg_id);
    state.notifications = [];
    renderNotificationBadge();
    // An emptied list still says what it is: a blank panel reads as a panel that
    // lost its contents rather than one with nothing in it.
    $('#notifications-list').innerHTML = `<div class="hit-empty">${esc(t('No new notifications.'))}</div>`;
    $('#notifications-clear').hidden = true;
  });
  $('#notifications-list').addEventListener('click', (event) => {
    const row = event.target.closest('.notification-row[data-peer]');
    if (!row) return;
    // Opening is only safe for the account that received the entry. Anything
    // else would open this account's chat with a key from another account's
    // session, so a mismatch does nothing at all rather than something wrong.
    const entry = state.notifications.find((n) => n.peer_key === row.dataset.peer && String(n.msg_id) === row.dataset.msgId);
    if (!entry || entry.owner !== signedInAccount()) return;
    closeNotifications(true);
    // The row knows which message it is about, and openPeer already jumps to a
    // post, so a click lands on the message rather than somewhere in the chat.
    openPeer(row.dataset.peer, Number(row.dataset.msgId) || 0);
  });
  $('#notifications').addEventListener('close', () => {
    if (!signedInAccount() || accountView.changing || $('#app').hidden) return;
    if (document.activeElement && !$('#notifications').contains(document.activeElement)) return;
    $('#btn-notifications').focus({ preventScroll: true });
  });
}

function chatMenuLeaveLabel(peer) {
  if (peer.kind === 'channel' && !peer.group) return 'Leave channel';
  return 'Leave group';
}


function chatMenuActions(dialog) {
  const actions = ['open'];
  const peer = dialog.peer.key;
  if (pendingChatMenuActions.has(chatMenuScope() + '|' + peer)) return actions;
  const unread = dialog.dialog.unread > 0 || dialog.dialog.unread_mark;
  actions.push(unread ? 'mark_read' : 'mark_unread');
  actions.push(dialog.dialog.folder === 1 ? 'unarchive' : 'archive');
  if (!activeTelegramFolder()) actions.push(dialog.dialog.pinned ? 'unpin' : 'pin');
  actions.push(chatMenuMuted(dialog) ? 'unmute' : 'mute');
  const saved = !isDeletedPeer(peerOf(peer)) && (peer === savedMessagesKey() ||
    state.status?.self?.id && peer === 'user:' + state.status.self.id);
  if (saved) return actions;
  if (dialog.peer.username && /^[a-z0-9_]{1,64}$/i.test(dialog.peer.username)) actions.push('copy_username');
  if (!isDeletedPeer(peerOf(peer))) actions.push('view_profile');
  actions.push('clear_history');
  // A basic group is left, not deleted: the call behind it removes this
  // account and the other members keep the group, so the label says so.
  if (peer.startsWith('channel:') || peer.startsWith('chat:')) actions.push('leave');
  else actions.push('delete');
  return actions;
}

function showChatRowMenu(row, point) {
  const peer = row.dataset.peer;
  const scope = chatMenuScope();
  const dialog = state.dialogs.find(entry => entry.peer.key === peer);
  if (accountView.changing || state.status?.state !== 'ready' || !scope || !dialog) return false;
  closeChatRowMenu();
  chatMenuTarget = { peer, scope };
  row.setAttribute('aria-expanded', 'true');
  const menu = $('#chat-row-menu');
  $('#chat-row-menu-title').textContent = peerTitle(dialog.peer, t('Unnamed'));
  $('#chat-row-menu-actions').innerHTML = chatMenuActions(dialog).map(action => {
    const label = action === 'leave' ? chatMenuLeaveLabel(dialog.peer) : chatMenuLabels[action];
    const danger = action === 'delete' || action === 'leave' ? ' class="danger"' : '';
    return `<button type="button" role="menuitem" tabindex="-1"${danger} data-chat-action="${action}">
      <svg viewBox="0 0 24 24" aria-hidden="true">${chatMenuIcons[action]}</svg><span>${esc(t(label))}</span>
    </button>`;
  }).join('');
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.hidden = false;
  const bounds = row.getBoundingClientRect();
  const rtl = document.documentElement.dir === 'rtl';
  const x = point?.x ?? (rtl ? bounds.right : bounds.left);
  const y = point?.y ?? bounds.bottom;
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const top = y + h > window.innerHeight - 8 ? (point?.y ?? bounds.top) - h : y;
  menu.style.left = Math.max(8, Math.min(rtl ? x - w : x, window.innerWidth - w - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(top, window.innerHeight - h - 8)) + 'px';
  menu.querySelector('[role="menuitem"]').focus({ preventScroll: true });
  return true;
}

// List, header and quick actions must still belong to the current account.
function dialogActionCurrent(scope) {
  return !accountView.changing && state.status?.state === 'ready' && chatMenuScope() === scope;
}

async function runChatMenuAction(action) {
  const target = chatMenuTarget;
  const dialog = target && state.dialogs.find(entry => entry.peer.key === target.peer);
  const current = () => !!target && dialogActionCurrent(target.scope);
  closeChatRowMenu(true);
  if (!current() || !dialog || !chatMenuActions(dialog).includes(action)) return;
  if (action === 'open') {
    openPeer(target.peer);
    return;
  }
  if (action === 'archive' || action === 'unarchive') return runArchive(target, action);
  if (action === 'copy_username') {
    if (!navigator.clipboard?.writeText) { toast(t('Could not copy'), true); return; }
    navigator.clipboard.writeText('@' + dialog.peer.username).then(() => {
      if (current()) toast(t('Copied'));
    }, () => toast(t('Could not copy'), true));
    return;
  }
  if (action === 'view_profile') {
    if (state.active === target.peer) { void openPeerProfile(); return; }
    void openPeer(target.peer).then(() => {
      if (current() && state.active === target.peer) void openPeerProfile();
    });
    return;
  }
  if (action === 'clear_history' || action === 'delete' || action === 'leave') {
    const title = peerTitle(dialog.peer, t('Unnamed'));
    // Every leave here also clears the history, so every leave says so. A
    // basic group is one action in two calls - messages.deleteChatUser for
    // this account, then the history with just_clear - and a refused clear
    // fails the whole action, so that sentence states it plainly. A channel or
    // supergroup is the same shape (channels.leaveChannel, then
    // channels.deleteHistory) but the leave has already happened by the time
    // the clear is asked for, so a refused clear cannot undo it; that sentence
    // says Uno will try, rather than promising a clear that may not come. The
    // noun follows chatMenuLeaveLabel, so a supergroup is told about the
    // group's history and a broadcast channel about the channel's. A private
    // chat is only deleted, and its own sentence says that.
    const key = action === 'clear_history' ? 'Clear the history of {name}?'
      : action === 'delete' ? 'Delete the chat with {name}? This removes its history from your account.'
        : dialog.peer.kind === 'chat'
          ? "Leave {name}? This also clears the chat's history and downloaded media from your account."
          : dialog.peer.kind === 'channel' && !dialog.peer.group
            ? "Leave {name}? Uno will try to clear the channel's history and downloaded media from your account."
            : "Leave {name}? Uno will try to clear the group's history and downloaded media from your account.";
    const question = t(key).split('{name}').join(title);
    const confirmKey = target.scope + '|' + target.peer;
    if (pendingChatMenuConfirm.has(confirmKey)) return;
    pendingChatMenuConfirm.set(confirmKey, true);
    let ok = false;
    try { ok = confirm(question); } finally { pendingChatMenuConfirm.delete(confirmKey); }
    if (!ok || !current()) return;
  }
  const actionKey = target.scope + '|' + target.peer;
  pendingChatMenuActions.add(actionKey);
  let confirmed = false;
  try {
    const result = await api('/api/dialog/action', {
      method: 'POST',
      body: JSON.stringify({ peer: target.peer, action }),
    });
    if (!current()) return;
    if (result?.ok !== true) throw new Error('action not confirmed');
    confirmed = true;
    if (['clear_history', 'delete', 'leave'].includes(action)) {
      if (action === 'clear_history') {
        toast(t('History cleared.'));
        if (state.active === target.peer) void openPeer(target.peer);
      } else {
        toast(t(action === 'delete' ? 'Chat deleted.' : 'Left the chat.'));
        if (state.active === target.peer) {
          resetConversation();
          $('#chat-pane').hidden = true;
          $('#empty-chat').hidden = false;
          $('#app').classList.remove('reading');
        }
      }
      await fetchDialogSnapshot(current);
      return;
    }
    if (['mute', 'unmute'].includes(action)) {
      toast(t(action === 'mute' ? 'Muted' : 'Unmuted'));
    }
    await fetchDialogSnapshot(current);
  } catch (err) {
    if (current()) {
      // An uncertain pin is not a failure: it is red only when the core says
      // Telegram refused it or that nothing was attempted.
      const uncertain = err?.outcome === 'unverified';
      toast(dialogActionFailureCopy(action, err, confirmed), !uncertain);
      // The list is the one place that can settle it, so it is refreshed once
      // rather than left showing a state nobody confirmed.
      if (uncertain) await fetchDialogSnapshot(current);
    }
  } finally {
    pendingChatMenuActions.delete(actionKey);
  }
}

// A chat action that did not confirm is one of three different pieces of news,
// and the generic sentence this replaced told a person none of them: whether
// Telegram refused it, whether it may have gone through, or whether nothing was
// attempted. The reason comes from the core as a stable code, so the words are
// chosen here and translated with the rest of the page.
function dialogActionFailureCopy(action, err, confirmed) {
  // Only pin and unpin have a sentence of their own here. The same caller also
  // runs mark as read, mark as unread and mute, and telling somebody their
  // "pin" failed when they marked a chat unread would be worse than the generic
  // sentence it replaced.
  const pinning = action === 'pin';
  const pinAction = action === 'pin' || action === 'unpin';
  // A rate limit is the one refusal that says when to try again, and losing
  // that number would be worse than the sentence it replaced.
  if (err?.outcome === 'refused' && err.retryAfter > 0) {
    return t('Telegram asked to wait {seconds} seconds before trying this again.').replace('{seconds}', String(err.retryAfter));
  }
  if (err?.outcome === 'refused') {
    if (!pinAction) return t('Telegram refused that change.');
    switch (err.reason) {
      case 'pin_limit': return t('Telegram refused: this account has reached its limit of pinned chats.');
      case 'empty_chat': return t('Telegram refused: a chat with a person needs a message before it can be pinned.');
      case 'chat_private': return t('Telegram refused: you are no longer in that chat.');
      case 'peer_invalid': return t('Telegram refused: that chat no longer exists.');
      case 'admin_required': return t('Telegram refused: you need to be an admin in that chat to do this.');
      case 'write_forbidden': return t('Telegram refused: you cannot change that chat.');
      default: return pinning ? t('Telegram refused to pin this chat.') : t('Telegram refused to unpin this chat.');
    }
  }
  if (err?.outcome === 'unverified') {
    if (!pinAction) return t('Uno could not confirm that change. Check the chat list before trying again.');
    return pinning
      ? t('Uno could not confirm whether the chat was pinned. Check the chat list before trying again.')
      : t('Uno could not confirm whether the chat was unpinned. Check the chat list before trying again.');
  }
  if (err?.outcome === 'stale') return t('The chat could not be read, so nothing was changed. Try again.');
  return t(confirmed ? 'Chat updated, but the list did not refresh.' : 'Could not confirm the update. Check the chat list before trying again.');
}

// All three archive controls share one in-flight lock. The original peer,
// action and scope are checked again even when a menu was open during a sync.
async function runArchive({ peer, scope }, action, button) {
  if (!scope || !peer || !['archive', 'unarchive'].includes(action)) return;
  const dialog = state.dialogs.find(entry => entry.peer.key === peer);
  const current = () => dialogActionCurrent(scope) && state.dialogs.some(entry => entry.peer.key === peer);
  if (!dialog || !current() || !chatMenuActions(dialog).includes(action)) return;
  const actionKey = scope + '|' + peer;
  pendingChatMenuActions.add(actionKey);
  let confirmed = false;
  button?.setAttribute('aria-busy', 'true');
  // Optimistic placement: the list reacts at once, and the snapshot after the
  // round-trip corrects anything Telegram decided differently.
  const before = dialog.dialog.folder;
  dialog.dialog.folder = action === 'archive' ? 1 : 0;
  renderDialogs();
  try {
    const result = await api('/api/dialog/action', {
      method: 'POST',
      body: JSON.stringify({ peer, action }),
    });
    // A refusal is corrected whoever is signed in when it lands, so it is
    // checked before the session guard: the session decides whether the result
    // can be shown, not whether a refused move may be left on screen.
    if (result?.ok !== true) throw new Error('action not confirmed');
    if (!current()) return;
    confirmed = true;
    // The placement is Telegram's now, not a guess. A competing list read can
    // land between the optimistic move and this answer and put the row back
    // where it was, so the confirmed placement goes back on whatever row object
    // is on screen. A read that answers after this is newer truth and stands.
    const shown = state.dialogs.find(entry => entry.peer.key === peer);
    if (shown) {
      shown.dialog.folder = action === 'archive' ? 1 : 0;
      renderDialogs();
    }
    toast(t(action === 'archive' ? 'Chat archived.' : 'Chat unarchived.'));
    // Leaving the archive view when its last chat leaves it reads as breakage;
    // refetch first so the empty state renders with fresh data.
    await fetchDialogSnapshot(current);
  } catch (err) {
    // A failed refresh cannot undo a successful Telegram write.
    if (confirmed) {
      if (current()) toast(t('Chat updated, but the list did not refresh.'), true);
      return;
    }
    // Revert by identity, not by key. A scope change can leave a different
    // object under the same peer key in the list, and that one belongs to
    // another account: only the object this click started with may be
    // corrected, and a reply from one session must never rewrite the next
    // session's data. If that object is gone there is nothing to correct.
    if (state.dialogs.includes(dialog)) {
      dialog.dialog.folder = before;
      renderDialogs();
      if (current()) toast(t('Could not confirm the update. Check the chat list before trying again.'), true);
    }
  } finally {
    pendingChatMenuActions.delete(actionKey);
    button?.removeAttribute('aria-busy');
  }
}

function bindChatRowMenu() {
  const list = $('#chatlist');
  const menu = $('#chat-row-menu');
  const rowFor = (event) => {
    if (event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return null;
    return event.target.closest('.row[data-peer]');
  };
  list.addEventListener('contextmenu', event => {
    const row = rowFor(event);
    if (!row) return;
    const keyboard = event.clientX === 0 && event.clientY === 0;
    if (showChatRowMenu(row, keyboard ? null : { x: event.clientX, y: event.clientY })) event.preventDefault();
  });
  list.addEventListener('keydown', event => {
    const row = rowFor(event);
    if (!row || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && showChatRowMenu(row)) event.preventDefault();
  });
  menu.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const button = event.target.closest('[data-chat-action]');
    if (button) void runChatMenuAction(button.dataset.chatAction);
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Tab') {
      closeChatRowMenu(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeChatRowMenu(true);
      return;
    }
    const buttons = $$('[role="menuitem"]', menu);
    const index = buttons.indexOf(document.activeElement);
    let next;
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % buttons.length; break;
      case 'ArrowUp': next = (index + buttons.length - 1) % buttons.length; break;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next]?.focus();
  });
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) closeChatRowMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target)) closeChatRowMenu(true);
  });
  document.addEventListener('contextmenu', event => {
    if (!list.contains(event.target) && !menu.contains(event.target)) closeChatRowMenu();
  });
  list.addEventListener('scroll', () => closeChatRowMenu(true), { passive: true });
  window.addEventListener('resize', () => closeChatRowMenu(true));
}

let messageMenuTarget = null;
const messageMenuLabels = { reply: 'Reply', react: 'Add a reaction', edit: 'Edit', select: 'Select',
  copy_link: 'Copy message link', delete: 'Delete', delete_me: 'Delete for me',
  delete_here: 'Delete from this device', pin: 'Pin', unpin: 'Unpin',
  forward: 'Forward', save_media: 'Save image', details: 'Message details',
  copy_text: 'Copy text', copy_image: 'Copy image',
  hide: 'Hide on this device', unhide: 'Show this message again' };

// A stand-in is this machine's own row for a message it sent before Telegram
// gave the message an id. Its number is not one Telegram knows, so it cannot be
// deleted for anyone; it can be removed here, and that removal sticks, because
// the core drops Telegram's copy when it arrives instead of storing it. The
// label says only what the action does and claims nothing about other devices.
const synthBase = 1e12;
function isStandInID(id) {
  return Number.isSafeInteger(Number(id)) && Number(id) >= synthBase;
}

// messageLinkFor returns the t.me URL of a channel or supergroup post, or ''
// when the chat has no message link (private users and basic groups have none
// in Telegram). A public username is preferred; otherwise the private /c/
// form, which works for members of the chat.
function messageLinkFor(message) {
  const peer = peerOf(message?.peer_key);
  if (!peer || peer.kind !== 'channel') return '';
  const id = Number(message.msg_id);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) return '';
  if (typeof peer.username === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{2,}$/.test(peer.username)) {
    return `https://t.me/${peer.username}/${id}`;
  }
  if (Number.isSafeInteger(Number(peer.id)) && Number(peer.id) > 0) {
    return `https://t.me/c/${Number(peer.id)}/${id}`;
  }
  return '';
}

function messageMenuActions(row, message) {
  const actions = ['reply', 'react', 'forward'];
  // Anything that takes bytes out of the app - copying text, copying a picture,
  // saving one - is offered unless the core has said this message is protected.
  // Offering it on an unknown is deliberate: the core is asked when the action
  // is used, and that answer is what authorises it. Hiding the action would mean
  // a person could never ask about a message the app has not refreshed yet.
  //
  // What this controls is what our menu offers. Content already rendered can be
  // captured another way, and none of this is a guarantee against that.
  if (message.noforwards !== 'protected') {
    if (message.media_kind === 'photo' && $('.shot img[data-media]', row)) actions.push('save_media');
    if (typeof message.text === 'string' && message.text.trim()) actions.push('copy_text');
    if (message.media_kind === 'photo' && $('.shot img[data-media]', row)) actions.push('copy_image');
  }
  // A media message's text is its caption, and Telegram edits captions through
  // the same messages.editMessage call as a plain text message.
  if (message.out === true && !message.ttl &&
      typeof message.text === 'string' && message.text.trim() && $('.bubble .body', row)) {
    actions.push('edit');
  }
  if (messageLinkFor(message)) actions.push('copy_link');
  // Offer Unpin for the pin currently displayed in this chat.
  if (message.msg_id > 0 && message.msg_id <= 2147483647) {
    actions.push(activePinnedMessage() === message.msg_id ? 'unpin' : 'pin');
  }
  // Details are facts the core already holds about this message, so the action
  // is offered for every message, including one this device only kept.
  actions.push('details');
  // Hiding is this device's own list, so it is offered on any real message and
  // never asks Telegram anything. A message that is only on screen because the
  // reader asked to see the hidden ones offers the way back instead.
  if (message.msg_id > 0 && message.msg_id <= 2147483647) actions.push(message.hidden ? 'unhide' : 'hide');
  actions.push('select');
  // Deleting your own message deletes it for everyone; another person's
  // message can only be deleted for this account. In a channel or supergroup
  // Telegram has no "delete for me" for someone else's post: the core can only
  // hide a local cache row without a Telegram request, so that action is left
  // out there rather than showing a success that may not hold. It is never
  // turned into delete-for-everyone.
  const peer = peerOf(message.peer_key);
  if (message.out === true) actions.push(isStandInID(message.msg_id) ? 'delete_here' : 'delete');
  else if (peer?.kind !== 'channel') actions.push('delete_me');
  return actions;
}

// activePinnedMessage is the message id the current chat pins, or 0. The core
// keeps it from Telegram's own pin update, so the interface never invents one.
function activePinnedMessage() {
  const dialog = state.dialogs.find(row => row.peer.key === state.active)?.dialog;
  const id = Number(dialog?.pinned_message);
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? id : 0;
}

// pinnedPreview is the one line the banner shows: the text if there is any,
// otherwise what kind of thing is pinned, so a photo or a voice note is still
// recognisable without opening it.
function pinnedPreview(message) {
  const text = typeof message?.text === 'string' ? message.text.trim() : '';
  if (text) return clipText(text, 120);
  const kind = message?.media_kind || '';
  if (kind === 'photo' || kind === 'video' || kind === 'sticker') return t('Pinned media');
  if (kind) return t('Pinned attachment');
  return t('Pinned message');
}

function renderPinnedBar() {
  const bar = $('#pinned-bar');
  if (!bar) return;
  const id = activePinnedMessage();
  bar.dataset.peer = state.active || '';
  bar.dataset.load = String(state.chatLoad);
  if (!state.active || !id) {
    bar.hidden = true;
    bar.dataset.id = '';
    $('#pinned-preview').textContent = '';
    return;
  }
  const message = state.messages.find(m => m.msg_id === id && m.peer_key === state.active);
  bar.dataset.id = String(id);
  $('#pinned-preview').textContent = pinnedPreview(message);
  bar.hidden = false;
}

function currentBannerPin() {
  const bar = $('#pinned-bar');
  const id = activePinnedMessage();
  return !bar.hidden && !accountView.changing && bar.dataset.peer === state.active &&
    bar.dataset.load === String(state.chatLoad) && Number(bar.dataset.id) === id ? id : 0;
}

async function pinMessage(msgID, pin) {
  if (!state.active || accountView.changing || !chatMenuScope() || state.status?.state !== 'ready' ||
      !Number.isSafeInteger(msgID) || msgID <= 0 || msgID > 2147483647) return;
  const key = state.active, load = state.chatLoad, scope = chatMenuScope();
  try {
    await api('/api/pin', {method: 'POST', body: JSON.stringify({peer: key, id: msgID, pin})});
  } catch (err) {
    if (state.active === key && state.chatLoad === load && chatMenuScope() === scope && !accountView.changing) {
      toast(err.message, true);
    }
  }
}

function messageMenuMessage(row) {
  if (!row?.isConnected || !$('#messages').contains(row) || state.searchTarget || state.selectMode || accountView.changing ||
      state.status?.state !== 'ready' || !state.active || !chatMenuScope()) return null;
  const id = Number(row.dataset.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const message = state.messages.find(m => m.msg_id === id && m.peer_key === state.active);
  return message && !message.deleted && !message.pending && !message.failed ? message : null;
}

function messageMenuCurrent(target) {
  return !accountView.changing && state.status?.state === 'ready' &&
    target.scope === chatMenuScope() && target.account === signedInAccount() &&
    target.load === state.chatLoad && target.peer === state.active;
}

const messageMenuTrigger = 'button[data-act="menu"][aria-controls="message-menu"]';

function closeMessageMenu(restore = false) {
  const target = messageMenuTarget;
  if (!target) return;
  messageMenuTarget = null;
  const menu = $('#message-menu');
  menu.hidden = true;
  menu.replaceChildren();
  target.trigger?.setAttribute('aria-expanded', 'false');
  if (restore && messageMenuCurrent(target)) {
    const history = $('#messages');
    const row = target.row.isConnected ? target.row :
      (target.trigger || target.preview) && $(`.msg[data-id="${target.id}"]`, history);
    if (row && messageMenuMessage(row)) {
      // A refresh can replace the trigger while the open menu still refers
      // to the same message. Restore focus, never execute the stale action.
      const trigger = target.preview
        ? $('.play.video[data-kind="video"]:not([hidden])', row) || $(messageMenuTrigger, row)
        : target.trigger && $(messageMenuTrigger, row);
      if (trigger) {
        // A replacement text row may hide its actions until focus enters it.
        // Reveal those actions before focusing More; leave media triggers alone.
        if (trigger.closest('.msg-actions')) {
          row.tabIndex = -1;
          row.focus({ preventScroll: true });
        }
        trigger.focus({ preventScroll: true });
      } else {
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
      }
    } else {
      history.focus({ preventScroll: true });
    }
  }
}

// messageDetailLines is what the details dialog says about one message: when it
// went out, what has happened to it since, and what it carries. Every line is a
// fact the core already holds - nothing is asked of Telegram when it opens - and
// a fact Telegram has not reported is left out rather than shown as a zero.
function messageDetailLines(message) {
  const stamp = ts => new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(ts * 1000));
  const count = n => Number(n).toLocaleString(dateLocale());
  const lines = [];
  const add = (label, value) => { if (value) lines.push(`${label}: ${value}`); };
  add(t('Sent'), message.ts ? stamp(message.ts) : '');
  add(t('Edited'), message.edit_ts ? stamp(message.edit_ts) : '');
  // A forward's own header carries when the original was published, which is a
  // different question from when this copy arrived.
  add(t('Original post'), message.fwd_date ? stamp(message.fwd_date) : '');
  add(t('views'), message.views ? count(message.views) : '');
  add(t('Forwards'), message.forwards ? count(message.forwards) : '');
  add(t('comments'), message.replies ? count(message.replies) : '');
  let media = {};
  try { media = JSON.parse(message.media_json || '{}') || {}; } catch { media = {}; }
  add(t('Name'), media.name || '');
  add(t('Size'), media.size ? bytes(media.size) : '');
  add(t('Type'), media.mime || '');
  // A resolution is two dimensions, not a quantity: no thousands separator.
  add(t('Resolution'), media.w && media.h ? `${media.w}×${media.h}` : '');
  add(t('Duration'), media.duration ? `${Math.floor(media.duration / 60)}:${String(media.duration % 60).padStart(2, '0')}` : '');
  add(t('Data centre'), media.dc ? count(media.dc) : '');
  return lines;
}

function showMessageDetails(message) {
  const lines = messageDetailLines(message);
  if (!lines.length) return;
  showAlert(lines.join('\n'));
  $('#alert-modal')?.classList.add('info');
}

function showMessageMenu(row, point, trigger = null, keyboard = false) {
  const message = messageMenuMessage(row);
  if (!message) return false;
  closeChatRowMenu();
  closeMessageMenu();
  const menu = $('#message-menu');
  messageMenuTarget = { row, trigger, keyboard, message, text: message.text, editTS: message.edit_ts,
    id: message.msg_id, peer: message.peer_key,
    load: state.chatLoad, scope: chatMenuScope(), account: signedInAccount() };
  const actions = messageMenuActions(row, message);
  menu.innerHTML = actions.map(a => `<button type="button" role="menuitem" tabindex="-1" data-message-menu-action="${a}">${esc(t(messageMenuLabels[a]))}</button>`).join('');
  menu.hidden = false;
  addVideoMessageMenuItem(menu, row, message, messageMenuTarget);
  trigger?.setAttribute('aria-expanded', 'true');
  positionMessageMenu(menu, row, point, trigger);
  const target = messageMenuTarget;
  requestAnimationFrame(() => {
    if (messageMenuTarget === target) menu.firstElementChild?.focus({ preventScroll: true });
  });
  return true;
}

function positionMessageMenu(menu, row, point, trigger) {
  const bounds = (trigger || $('.bubble', row)).getBoundingClientRect();
  const rtl = document.documentElement.dir === 'rtl';
  const x = point?.x ?? (rtl ? bounds.right : bounds.left);
  const y = point?.y ?? bounds.bottom;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const top = y + h > window.innerHeight - 8 ? (point?.y ?? bounds.top) - h : y;
  menu.style.left = Math.max(8, Math.min(rtl ? x - w : x, window.innerWidth - w - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(top, window.innerHeight - h - 8)) + 'px';
}

// The action pill normally overlaps the top of its bubble. When that bubble
// reaches a clipped edge of the scroller, keep the pill reachable without
// adding padding to history (which would move unread anchors). Only the
// hovered and/or focused row is measured, never the entire message window.
function bindMessageActionPlacement(history) {
  let hovered = null, focused = null, frame = 0;
  const pillOf = row => row?.querySelector('.msg-actions');
  const clear = row => {
    const pill = pillOf(row);
    pill?.style.removeProperty('--action-top');
    pill?.style.removeProperty('--action-inline-end');
  };
  const fit = row => {
    const pill = pillOf(row);
    const bubble = pill?.parentElement;
    if (!row?.isConnected || !bubble || !pill.offsetHeight) { clear(row); return; }
    const box = history.getBoundingClientRect();
    const rect = bubble.getBoundingClientRect();
    const size = pill.getBoundingClientRect();
    const style = getComputedStyle(pill);
    // Include the scroller's client edges (including an RTL scrollbar).
    // Three pixels also leave space for the button's focus outline.
    const top = Math.max(0, box.top + history.clientTop) + 3;
    const bottom = Math.min(innerHeight, box.top + history.clientTop + history.clientHeight) - 3;
    const left = Math.max(0, box.left + history.clientLeft) + 3;
    const right = Math.min(innerWidth, box.left + history.clientLeft + history.clientWidth) - 3;
    if (rect.bottom <= top || rect.top >= bottom || size.height > bottom - top || size.width > right - left) {
      clear(row);
      return;
    }
    const overlap = parseFloat(style.getPropertyValue('--action-overlap'));
    const end = parseFloat(style.getPropertyValue('--action-end'));
    if (!Number.isFinite(overlap) || !Number.isFinite(end)) { clear(row); return; }
    const originY = rect.top + bubble.clientTop;
    const normalTop = originY - overlap;
    // Flip beneath a top-clipped bubble when there is room there. A tall,
    // partly visible bubble has neither outside edge available; tuck the
    // pill just inside the viewport instead, only while it is in use.
    const below = originY + bubble.clientHeight + overlap - size.height;
    const y = normalTop < top && below >= top && below + size.height <= bottom
      ? below : Math.max(top, Math.min(normalTop, bottom - size.height));
    if (Math.abs(y - normalTop) < 0.5) pill.style.removeProperty('--action-top');
    else pill.style.setProperty('--action-top', (y - originY) + 'px');
    const originX = rect.left + bubble.clientLeft;
    const rtl = style.direction === 'rtl';
    const normalLeft = rtl ? originX + end : originX + bubble.clientWidth - end - size.width;
    const x = Math.max(left, Math.min(normalLeft, right - size.width));
    if (Math.abs(x - normalLeft) < 0.5) pill.style.removeProperty('--action-inline-end');
    else pill.style.setProperty('--action-inline-end', (end + (rtl ? x - normalLeft : normalLeft - x)) + 'px');
  };
  const schedule = () => {
    if (frame || (!hovered && !focused)) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (hovered) fit(hovered);
      if (focused && focused !== hovered) fit(focused);
      if (hovered && !hovered.isConnected) hovered = null;
      if (focused && !focused.isConnected) focused = null;
      // A keyboard menu follows its focused trigger after a scroll; update
      // its anchor after the geometry above, without invoking menu actions.
      const target = messageMenuTarget;
      if (target?.keyboard && target.trigger && target.row === focused &&
          target.row.contains(target.trigger) && messageMenuCurrent(target) &&
          messageMenuMessage(target.row) === target.message) {
        positionMessageMenu($('#message-menu'), target.row, null, target.trigger);
      }
    });
  };
  const rowOf = target => {
    const row = target?.closest?.('.msg');
    return row && history.contains(row) && pillOf(row) ? row : null;
  };
  const set = (kind, row) => {
    const old = kind === 'hover' ? hovered : focused;
    if (kind === 'hover') hovered = row;
    else focused = row;
    if (old && old !== hovered && old !== focused) clear(old);
    schedule();
  };
  history.addEventListener('pointerover', event => set('hover', rowOf(event.target)));
  history.addEventListener('pointerout', event => {
    if (!hovered?.contains(event.relatedTarget)) set('hover', rowOf(event.relatedTarget));
  });
  history.addEventListener('focusin', event => set('focus', rowOf(event.target)));
  history.addEventListener('focusout', event => {
    if (!focused?.contains(event.relatedTarget)) set('focus', rowOf(event.relatedTarget));
  });
  history.addEventListener('scroll', schedule, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(schedule).observe(history);
}

function bindMessageMenu() {
  const history = $('#messages');
  const menu = $('#message-menu');
  bindMessageActionPlacement(history);
  const visibleTarget = () => {
    const bounds = history.getBoundingClientRect();
    return [...history.querySelectorAll('.msg')].reverse().find(row => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom && messageMenuMessage(row);
    });
  };
  history.addEventListener('contextmenu', event => {
    if (!event.isTrusted || window.getSelection()?.isCollapsed === false) return;
    const target = event.target;
    if (target.closest('a, button, audio, video, input, textarea, select, [contenteditable], img[data-media]')) return;
    const row = target.closest('.bubble')?.closest('.msg');
    if (showMessageMenu(row, { x: event.clientX, y: event.clientY })) event.preventDefault();
  });
  history.addEventListener('keydown', event => {
    if (!event.isTrusted || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    const request = event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
    if (request && window.getSelection()?.isCollapsed === false) return;
    if (!request && (!event.target.matches('.msg') || !['ArrowUp', 'ArrowDown'].includes(event.key))) return;
    const trigger = request && event.target.matches(messageMenuTrigger) ? event.target : null;
    const row = event.target === history ? visibleTarget() :
      trigger ? trigger.closest('.msg') : event.target.matches('.msg') ? event.target : null;
    if (!row) return;
    if (request) {
      if (showMessageMenu(row, null, trigger, true)) event.preventDefault();
    } else if (event.target !== history && !event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      const rows = [...history.querySelectorAll('.msg')].filter(messageMenuMessage);
      const index = rows.indexOf(row);
      const next = index >= 0 ? rows[index + (event.key === 'ArrowDown' ? 1 : -1)] : null;
      if (next) { event.preventDefault(); next.tabIndex = -1; next.focus(); }
    }
  });
  menu.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const button = event.target.closest('[data-message-menu-action]');
    const target = messageMenuTarget;
    const message = target && messageMenuMessage(target.row);
    const action = button?.dataset.messageMenuAction;
    closeMessageMenu(true);
    if (!message || message !== target.message || !messageMenuCurrent(target) ||
        messageMenuMessage(target.row) !== message || !messageMenuActions(target.row, message).includes(action)) return;
    if (action === 'edit' && message.text === target.text && message.edit_ts === target.editTS) {
      startEdit(message.msg_id, message);
    }
    if (action === 'reply') startReply(message.msg_id);
    if (action === 'forward') startForward(message.msg_id);
    // Every export asks the core at the moment it is used, not when the menu was
    // built: the answer can be stale, and a button offered a second ago is not
    // permission now.
    if (action === 'save_media' || action === 'copy_text' || action === 'copy_image') {
      void exportWithPermission(message, action, target.row);
    }
    if (action === 'pin') void pinMessage(message.msg_id, true);
    if (action === 'unpin') void pinMessage(message.msg_id, false);
    if (action === 'react') {
      openReactionPicker(message.msg_id);
      target.row.querySelector('#react-picker button')?.focus({ preventScroll: true });
    }
    if (action === 'details') showMessageDetails(message);
    if (action === 'select') startSelect(message.msg_id);
    if (action === 'copy_link') {
      const link = messageLinkFor(message);
      if (link) navigator.clipboard.writeText(link).then(() => toast(t('Copied')), () => toast(t('Could not copy'), true));
    }
    if (action === 'hide') void hideMessage(message, true);
    if (action === 'unhide') void hideMessage(message, false);
    if (action === 'delete') void deleteMessage(message.msg_id, true);
    if (action === 'delete_me') void deleteMessage(message.msg_id, false);
    if (action === 'delete_here') void deleteMessage(message.msg_id, false);
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      closeMessageMenu(true);
      return;
    }
    const buttons = [...menu.querySelectorAll('[role="menuitem"]')];
    const index = buttons.indexOf(document.activeElement);
    let next;
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % buttons.length; break;
      case 'ArrowUp': next = (index + buttons.length - 1) % buttons.length; break;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next]?.focus({ preventScroll: true });
  });
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) closeMessageMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target)) closeMessageMenu();
  });
  history.addEventListener('scroll', () => {
    const target = messageMenuTarget;
    if (!target) return;
    // Tab can queue a scroll before Enter opens the menu. Follow the same
    // visible keyboard trigger, but never carry actions to a replacement row.
    const { trigger, row } = target;
    if (target.keyboard && trigger && row.contains(trigger) && messageMenuCurrent(target) &&
        messageMenuMessage(row) === target.message) {
      const box = history.getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > box.top && rect.top < box.bottom) {
        positionMessageMenu(menu, row, null, trigger);
        return;
      }
    }
    closeMessageMenu(true);
  }, { passive: true });
  window.addEventListener('resize', () => closeMessageMenu(true));
  new MutationObserver(() => {
    if (messageMenuTarget && !messageMenuTarget.row.isConnected) closeMessageMenu(true);
  }).observe(history, { childList: true, subtree: true });
  bindVideoPreviewMenu(history);
}

function messageMenuVideoSave(row, message) {
  if (!useBridge() || !accountView.snapshot?.scope || !videoSaveEligible(message) || videoSaves.size) return null;
  const save = $('button[data-video-save]', row);
  return save && !save.disabled && save.getAttribute('aria-disabled') !== 'true' &&
    save.dataset.peer === message.peer_key && Number(save.dataset.msgId) === message.msg_id ? save : null;
}

function addVideoMessageMenuItem(menu, row, message, target) {
  if (!messageMenuVideoSave(row, message)) return;
  const account = signedInAccount(), media = message.media_json;
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('role', 'menuitem');
  button.tabIndex = -1;
  button.dataset.messageMenuAction = 'download';
  button.textContent = t('Download video') + '…';
  menu.insertBefore(button, menu.lastElementChild);
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (!event.isTrusted || messageMenuTarget !== target) return;
    const save = messageMenuMessage(row) === message && message.media_json === media &&
      target.load === state.chatLoad && target.scope === chatMenuScope() &&
      target.peer === state.active && account === signedInAccount()
      ? messageMenuVideoSave(row, message) : null;
    closeMessageMenu(true);
    // The card and menu share the native picker and Telegram protection checks.
    if (save) void saveVideo(save);
  });
}

function bindVideoPreviewMenu(history) {
  const open = (event, preview, point) => {
    if (!event.isTrusted || !preview || preview.hidden || window.getSelection()?.isCollapsed === false) return;
    const row = preview.closest('.msg'), message = messageMenuMessage(row);
    if (!message || preview.dataset.peer !== message.peer_key || Number(preview.dataset.id) !== message.msg_id ||
        !messageMenuVideoSave(row, message)) return;
    if (showMessageMenu(row, point)) {
      messageMenuTarget.preview = preview;
      event.preventDefault();
    }
  };
  const selector = '.play.video[data-kind="video"]';
  history.addEventListener('contextmenu', event => {
    open(event, event.target.closest(selector), { x: event.clientX, y: event.clientY });
  });
  history.addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
        !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
    open(event, event.target.matches(selector) ? event.target : null, null);
  });
}

/* ---------- shared popup menu helpers ---------- */

// Place a popup menu at the pointer, or beside its trigger for keyboard
// opens, inside the viewport. RTL menus align to the trigger's start edge.
function placePopupMenu(menu, point, bounds) {
  menu.style.left = menu.style.top = '0px';
  const rtl = document.documentElement.dir === 'rtl';
  const box = bounds || { left: point.x, right: point.x, top: point.y, bottom: point.y };
  const x = point ? point.x : (rtl ? box.right : box.left);
  const y = point ? point.y : box.bottom;
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const top = y + h > window.innerHeight - 8 ? (point ? point.y : box.top) - h : y;
  menu.style.left = Math.max(8, Math.min(rtl ? x - w : x, window.innerWidth - w - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(top, window.innerHeight - h - 8)) + 'px';
}

function focusMenuFirst(menu) {
  menu.scrollTop = 0;
  menu.querySelector('[role="menuitem"]')?.focus({ preventScroll: true });
}

// Roving focus and Escape/Tab dismissal shared by the newer context menus.
function bindPopupMenuKeys(menu, close) {
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      close(true);
      return;
    }
    const items = $$('[role="menuitem"]', menu);
    const index = items.indexOf(document.activeElement);
    let next;
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % items.length; break;
      case 'ArrowUp': next = (index + items.length - 1) % items.length; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const item = items[next];
    if (!item) return;
    item.focus({ preventScroll: true });
    // Keep the history and outer layers still. Only reveal the focused row
    // within this popup, which can be shorter than its list of actions.
    if (menu.scrollHeight <= menu.clientHeight) return;
    const top = menu.getBoundingClientRect().top + menu.clientTop;
    const bottom = top + menu.clientHeight;
    const row = item.getBoundingClientRect();
    if (row.top < top) menu.scrollTop += Math.floor(row.top - top);
    else if (row.bottom > bottom) menu.scrollTop += Math.ceil(row.bottom - bottom);
  });
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) close(false);
  });
}

function menuItemMarkup(attr, action, label, icon) {
  return `<button type="button" role="menuitem" tabindex="-1" ${attr}="${esc(action)}">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span>${esc(label)}</span></button>`;
}

/* ---------- chat header context menu ---------- */

// Only a fresh, explicitly requested snapshot. Never decorate scheduled
// previews with regular message actions: their IDs are a different namespace.
let scheduledView = null;
function closeScheduled() {
  const view = scheduledView;
  if (!view) return;
  scheduledView = null;
  view.request?.abort();
  const box = $('#scheduled');
  if (box.open) box.close();
  $('#scheduled-status').textContent = '';
  $('#scheduled-peer').textContent = '';
  $('#scheduled-items').replaceChildren();
  $('#scheduled-items').hidden = true;
}

function scheduledCurrent(view) {
  return view && view === scheduledView && $('#scheduled').open && chatHeaderMenuCurrent(view.target) &&
    chatHeaderMenuModel().actions.includes('scheduled');
}

function openScheduled(target) {
  if (!chatHeaderMenuCurrent(target) || scheduledView) return;
  scheduledView = { target };
  $('#scheduled-peer').textContent = target.title;
  $('#scheduled').showModal();
  void refreshScheduled(scheduledView);
}

async function refreshScheduled(view) {
  if (!scheduledCurrent(view) || view.request) return;
  const status = $('#scheduled-status');
  const list = $('#scheduled-items');
  const button = $('#scheduled-refresh');
  list.replaceChildren();
  list.hidden = true;
  button.setAttribute('aria-disabled', 'true');
  status.textContent = t('Loading scheduled messages…');
  const request = view.request = new AbortController();
  try {
    const data = await withTimeout(api('/api/scheduled?peer=' + encodeURIComponent(view.target.peer),
      { cache: 'no-store', deadlineMs: 9000, signal: request.signal }), 9500);
    if (!scheduledCurrent(view)) return;
    if (data?.peer !== view.target.peer || typeof data.partial !== 'boolean' ||
        !Array.isArray(data.items) || data.items.length > 200) throw new Error();
    // No timeZone is passed on purpose: the queue is shown in the zone the
    // person is in, which is what docs/PARITY.md promises.
    const dates = new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' });
    const rows = data.items.map(item => {
      if (!Number.isInteger(item?.date) || item.date <= 0 || item.date > 0x7fffffff ||
          typeof item.preview !== 'string' || [...item.preview].length > 180 ||
          typeof item.processing !== 'boolean' || typeof item.repeats !== 'boolean') throw new Error();
      const row = document.createElement('li');
      const when = document.createElement('strong');
      const text = document.createElement('p');
      const date = item.date === 0x7ffffffe ? t('When online') : dates.format(item.date * 1000);
      when.textContent = item.processing ? t('Processing video') : date;
      if (item.repeats) when.textContent += ' · ' + t('Repeats');
      text.dir = 'auto';
      text.textContent = item.preview || t('Preview unavailable');
      row.append(when, text);
      return row;
    });
    list.replaceChildren(...rows);
    list.hidden = !rows.length;
    status.textContent = data.partial ? t('Some scheduled messages could not be shown.') :
      rows.length ? '' : t('No scheduled messages in this chat.');
  } catch {
    if (scheduledCurrent(view)) status.textContent = t('Could not load scheduled messages. Try refreshing.');
  } finally {
    request.abort();
    if (view === scheduledView) {
      view.request = null;
      button.removeAttribute('aria-disabled');
      if (!scheduledCurrent(view)) closeScheduled();
    }
  }
}

function bindScheduled() {
  const box = $('#scheduled');
  box.addEventListener('close', () => { if (!box.open) closeScheduled(); });
  $('#scheduled-close').addEventListener('click', closeScheduled);
  $('#scheduled-refresh').addEventListener('click', event => {
    if (event.isTrusted) void refreshScheduled(scheduledView);
  });
}

function bindMembers() {
  const box = $('#members');
  box.addEventListener('close', () => { if (!box.open) closeMembers(); });
  $('#members-close').addEventListener('click', closeMembers);
  $('#members-refresh').addEventListener('click', event => {
    if (event.isTrusted) void refreshMembers(membersView);
  });
}

const chatHeaderMenuItems = {
  scheduled: ['Scheduled messages', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'],
  archive: [chatMenuLabels.archive, chatMenuIcons.archive],
  unarchive: [chatMenuLabels.unarchive, chatMenuIcons.unarchive],
  copy_name: ['Copy chat name', '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'],
  jump_start: ['Jump to the beginning', '<path d="M6 5v14"/><path d="M18 6l-8 6 8 6z"/>'],
  profile: ['View chat profile', '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>'],
  search: ['Search in this chat', '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>'],
  members: ['Members', '<circle cx="9" cy="8" r="3"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15 19a5 5 0 0 1 6-4.6"/>'],
  join_requests: ['Join requests', '<circle cx="10" cy="8" r="3"/><path d="M4 19a6 6 0 0 1 9-5.2"/><path d="M18 8v6M15 11h6"/>'],
  vault: ['Series in this channel', '<path d="M4 6h16v12H4z"/><path d="M9 6v12M15 6v12"/>'],
  reload: ['Reload history', '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>'],
  hidden: ['Show hidden messages', '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>'],
};
let chatHeaderMenuTarget = null;

// The member list is read when the panel opens and never cached: a roster that
// is a day old names people who have left. The rows are the core's projection -
// names, usernames, owner, admin, self - and this draws them in that order
// rather than sorting them again, because two orders that disagree is worse
// than either.
let membersView = null;

function membersCurrent(view) {
  return Boolean(view && membersView === view && chatHeaderMenuCurrent(view.target));
}

function openMembers(target) {
  if (!chatHeaderMenuCurrent(target) || membersView) return;
  membersView = { target, request: null };
  $('#members-peer').textContent = target.title;
  $('#members').showModal();
  void refreshMembers(membersView);
}

function closeMembers() {
  const view = membersView;
  membersView = null;
  if (view?.request) view.request.abort();
  $('#members-list').replaceChildren();
  $('#members-list').hidden = true;
  $('#members-status').textContent = '';
  $('#members-count').textContent = '';
  if ($('#members').open) $('#members').close();
}

async function refreshMembers(view) {
  if (!membersCurrent(view) || view.request) return;
  const status = $('#members-status');
  const list = $('#members-list');
  const count = $('#members-count');
  const button = $('#members-refresh');
  list.replaceChildren();
  list.hidden = true;
  count.textContent = '';
  button.setAttribute('aria-disabled', 'true');
  status.textContent = t('Loading members…');
  const request = view.request = new AbortController();
  try {
    const data = await withTimeout(api('/api/members?peer=' + encodeURIComponent(view.target.peer),
      { cache: 'no-store', deadlineMs: 9000, signal: request.signal }), 9500);
    if (!membersCurrent(view)) return;
    if (data?.peer !== view.target.peer || !Array.isArray(data.members) ||
        !Number.isInteger(data.total) || data.total < 0 || data.members.length > 200) throw new Error();
    for (const member of data.members) {
      if (typeof member?.key !== 'string' || typeof member.name !== 'string' ||
          !['user', 'bot', 'deleted'].includes(member.kind)) throw new Error();
    }
    if (!data.members.length) {
      status.textContent = t('Nobody is listed here.');
      return;
    }
    const rows = data.members.map((member) => {
      const row = document.createElement('li');
      row.className = 'member-row';
      row.dataset.member = member.key;
      const name = document.createElement('strong');
      name.dir = 'auto';
      name.textContent = member.name;
      row.append(name);
      if (member.username) {
        const handle = document.createElement('span');
        handle.className = 'member-username';
        handle.dir = 'ltr';
        handle.textContent = '@' + member.username;
        row.append(handle);
      }
      // Who someone is comes before what they may do: "owner" and "admin" are
      // answers to a different question than "which of these is me".
      if (member.owner) row.append(membersBadge(t('Owner')));
      else if (member.admin) row.append(membersBadge(t('Admin')));
      if (member.self) row.append(membersBadge(t('You')));
      if (member.kind === 'bot') row.append(membersBadge(t('Bot')));
      if (member.kind === 'deleted') row.append(membersBadge(t('Deleted account')));
      return row;
    });
    list.replaceChildren(...rows);
    list.hidden = false;
    status.textContent = '';
    // The page is what Uno asked for; the total is what the chat holds. Saying
    // both is the difference between a short roster and a truncated one.
    count.textContent = data.members.length < data.total
      ? t('{shown} of {total} shown').replace('{shown}', String(data.members.length)).replace('{total}', String(data.total))
      : t('{total} members').replace('{total}', String(data.total));
  } catch (err) {
    if (!membersCurrent(view)) return;
    status.textContent = t('Could not load the member list.');
  } finally {
    if (membersCurrent(view)) {
      view.request = null;
      button.removeAttribute('aria-disabled');
    }
  }
}

function membersBadge(text) {
  const badge = document.createElement('span');
  badge.className = 'member-badge';
  badge.textContent = text;
  return badge;
}

// Join requests: the people a channel is holding at the door. The list is read
// fresh every time the panel opens and never cached, and every decision carries
// the one-use handle the core minted for that person in that listing. A decision
// without one is refused on purpose: the list on screen can be minutes old, and
// letting the wrong person into a channel is not a mistake that can be taken
// back quietly.
let joinRequestsView = null;

function joinRequestsCurrent(view) {
  return Boolean(view && joinRequestsView === view && chatHeaderMenuCurrent(view.target));
}

function openJoinRequests(target) {
  if (!chatHeaderMenuCurrent(target) || joinRequestsView) return;
  joinRequestsView = { target, request: null, deciding: false };
  $('#join-requests-peer').textContent = target.title;
  $('#join-requests').showModal();
  void refreshJoinRequests(joinRequestsView);
}

function closeJoinRequests() {
  const view = joinRequestsView;
  joinRequestsView = null;
  if (view?.request) view.request.abort();
  $('#join-requests-list').replaceChildren();
  $('#join-requests-list').hidden = true;
  $('#join-requests-status').textContent = '';
  $('#join-requests-count').textContent = '';
  if ($('#join-requests').open) $('#join-requests').close();
}

// A refusal is an answer, not something to retry: Telegram says who may look,
// and the words here are the ones the core sends back rather than a guess.
function joinRequestsRefusal(err) {
  switch (err?.status) {
    case 403: return t('Only an admin of this channel can see who is waiting.');
    case 404: return t("That channel's join requests are not available.");
    case 409: return t('This account is not the one that asked.');
    case 503: return t('Uno could not verify the complete join-request list. Try again.');
    default: return t('Could not load the join requests.');
  }
}

async function refreshJoinRequests(view) {
  if (!joinRequestsCurrent(view) || view.request) return;
  const status = $('#join-requests-status');
  const list = $('#join-requests-list');
  const count = $('#join-requests-count');
  const button = $('#join-requests-refresh');
  list.replaceChildren();
  list.hidden = true;
  count.textContent = '';
  button.setAttribute('aria-disabled', 'true');
  status.textContent = t('Loading join requests…');
  const request = view.request = new AbortController();
  try {
    const data = await withTimeout(api('/api/join-requests?peer=' + encodeURIComponent(view.target.peer) +
      '&account_id=' + encodeURIComponent(view.target.account),
      { cache: 'no-store', deadlineMs: 20000, signal: request.signal }), 20500);
    if (!joinRequestsCurrent(view)) return;
    if (data?.peer !== view.target.peer || !Array.isArray(data.requests)) throw new Error();
    for (const row of data.requests) {
      if (typeof row?.user_key !== 'string' || typeof row.name !== 'string') throw new Error();
    }
    if (!data.requests.length) {
      status.textContent = t('Nobody is waiting to join.');
      return;
    }
    list.replaceChildren(...data.requests.map((row) => joinRequestRow(view, row)));
    list.hidden = false;
    status.textContent = '';
    count.textContent = t('{n} waiting').replace('{n}', String(data.requests.length));
  } catch (err) {
    if (!joinRequestsCurrent(view)) return;
    status.textContent = joinRequestsRefusal(err);
  } finally {
    if (joinRequestsCurrent(view)) {
      view.request = null;
      button.removeAttribute('aria-disabled');
    }
  }
}

function joinRequestRow(view, row) {
  const item = document.createElement('li');
  item.dataset.request = row.user_key;
  const who = document.createElement('div');
  who.className = 'join-request-who';
  const name = document.createElement('strong');
  name.dir = 'auto';
  name.textContent = row.name;
  who.append(name);
  if (row.username) {
    const handle = document.createElement('span');
    handle.className = 'member-username';
    handle.dir = 'ltr';
    handle.textContent = '@' + row.username;
    who.append(handle);
  }
  if (row.about) {
    const about = document.createElement('p');
    about.className = 'join-request-about';
    about.dir = 'auto';
    about.textContent = row.about;
    who.append(about);
  }
  if (row.requested_at) {
    const when = document.createElement('p');
    when.className = 'join-request-when';
    when.textContent = t('Asked {when}').replace('{when}', rowTime(row.requested_at));
    who.append(when);
  }
  item.append(who);

  // A row with no handle is display-only: the core could not verify the live
  // identity Telegram sent for it, so it offers no decision rather than one
  // that would be refused.
  const actions = document.createElement('div');
  actions.className = 'join-request-actions';
  if (typeof row.revision === 'string' && row.revision) {
    const approve = document.createElement('button');
    approve.type = 'button';
    approve.className = 'approve';
    approve.textContent = t('Approve');
    approve.addEventListener('click', () => void decideJoinRequest(view, row, true));
    const decline = document.createElement('button');
    decline.type = 'button';
    decline.textContent = t('Decline');
    decline.addEventListener('click', () => void decideJoinRequest(view, row, false));
    actions.append(approve, decline);
  } else {
    const note = document.createElement('p');
    note.className = 'join-request-note';
    note.textContent = t('This request cannot be decided yet.');
    item.append(note);
  }
  item.append(actions);
  return item;
}

async function decideJoinRequest(view, row, approve) {
  if (!joinRequestsCurrent(view) || view.deciding) return;
  view.deciding = true;
  const status = $('#join-requests-status');
  const buttons = view.target ? $('#join-requests-list').querySelectorAll('button') : [];
  for (const button of buttons) button.setAttribute('aria-disabled', 'true');
  status.textContent = approve ? t('Approving…') : t('Declining…');
  let said = '';
  try {
    await api('/api/join-requests/decide', {
      method: 'POST',
      body: JSON.stringify({
        account_id: view.target.account, peer: view.target.peer,
        user: row.user_key, revision: row.revision, approve,
      }),
    });
  } catch (err) {
    if (!joinRequestsCurrent(view)) return;
    // Someone else answered it, or the person withdrew: say that rather than
    // leaving a row on screen that no longer exists.
    said = err?.status === 409 ? t('That request is no longer waiting.')
      : err?.status === 403 ? t('Only an admin of this channel can decide who joins.')
      : err?.status === 503 ? t('Uno could not verify the complete join-request list. Try again.')
      : t('Uno could not send that decision.');
  } finally {
    view.deciding = false;
    for (const button of buttons) button.removeAttribute('aria-disabled');
  }
  if (!joinRequestsCurrent(view)) return;
  // The list is re-read either way: after a decision because the row is gone,
  // and after a refusal because the list that produced it is out of date.
  await refreshJoinRequests(view);
  if (said && joinRequestsCurrent(view)) status.textContent = said;
}

function bindJoinRequests() {
  const box = $('#join-requests');
  box.addEventListener('close', () => { if (!box.open) closeJoinRequests(); });
  $('#join-requests-close').addEventListener('click', closeJoinRequests);
  $('#join-requests-refresh').addEventListener('click', event => {
    if (event.isTrusted) void refreshJoinRequests(joinRequestsView);
  });
}

function chatHeaderMenuModel() {
  if (accountView.changing || state.status?.state !== 'ready' || !state.active || !signedInAccount() ||
      !chatMenuScope() || $('#chat-pane').hidden || $('#app').hidden) return null;
  const peer = peerOf(state.active);
  if (!peer) return null;
  const saved = !isDeletedPeer(peer) && state.active === savedMessagesKey();
  const title = saved ? t('Saved Messages') : peerTitle(peer, t('Unnamed'));
  const actions = [];
  if (title && title !== t('Unnamed') && !isDeletedPeer(peer)) actions.push('copy_name');
  actions.push('profile', 'search');
  if (!isDeletedPeer(peer) && (saved || state.dialogs.some(d => d.peer.key === state.active))) actions.push('scheduled');
  // A roster belongs to a chat: a person has no member list, and Saved Messages
  // is a conversation with yourself.
  if (!saved && !isDeletedPeer(peer) && (peer.kind === 'chat' || peer.kind === 'channel')) actions.push('members');
  // Join requests belong to a channel that asks before letting someone in. The
  // core asks Telegram whether this account administers it; a channel this
  // account does not run answers with that refusal rather than hiding the entry,
  // because hiding it would look like the feature does not exist.
  if (!saved && !isDeletedPeer(peer) && peer.kind === 'channel') actions.push('join_requests');
  actions.push('vault');
  const entry = state.dialogs.find(d => d.peer.key === state.active);
  if (entry && !saved) {
    const action = entry.dialog.folder === 1 ? 'unarchive' : 'archive';
    if (chatMenuActions(entry).includes(action)) actions.push(action);
  }
  actions.push('reload');
  // The way back to what this device is holding out of sight. It appears only
  // when there is something to show, and its label says which way it goes.
  if (state.hiddenCount > 0) actions.push('hidden');
  // Walking a chat all the way back to its first message only makes sense for
  // a full view of real history: not a search hit or linked post window, and
  // only when there may be more above what is loaded.
  if (!state.searchTarget && (state.hasMore || state.memFrom > 0) && !unreadJumpView) actions.push('jump_start');
  return { title, actions };
}

// toggleHiddenShown is a change of view over the same messages. The page is read
// again because the filter runs as the page is applied, and a message the reader
// hid is not in the list to be drawn back.
function toggleHiddenShown() {
  const key = state.active;
  if (!key) return;
  state.showHidden = { ...(state.showHidden || {}), [hiddenScope(key)]: !showHidden(key) };
  reloadCurrentHistory();
}

function chatHeaderMenuCurrent(target) {
  const model = target && chatHeaderMenuModel();
  return Boolean(model && target.peer === state.active && target.account === signedInAccount() &&
    target.scope === chatMenuScope() && target.load === state.chatLoad && target.title === model.title);
}

function closeChatHeaderMenu(restore = false) {
  const target = chatHeaderMenuTarget;
  if (!target) return;
  chatHeaderMenuTarget = null;
  $('#btn-chat-actions').setAttribute('aria-expanded', 'false');
  $('#chat-header-menu').hidden = true;
  $('#btn-chat-actions').setAttribute('aria-expanded', 'false');
  $('#chat-header-menu-actions').replaceChildren();
  if (restore && chatHeaderMenuCurrent(target)) {
    const header = $('.chat-head');
    const trigger = target.trigger?.isConnected && header.contains(target.trigger) ? target.trigger : $('#btn-peer-profile');
    if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
    else $('#messages').focus({ preventScroll: true });
  }
}

function showChatHeaderMenu(trigger, point) {
  const model = chatHeaderMenuModel();
  if (!model) return false;
  closeChatHeaderMenu();
  const menu = $('#chat-header-menu');
  chatHeaderMenuTarget = {
    peer: state.active, account: signedInAccount(), scope: chatMenuScope(), load: state.chatLoad,
    title: model.title, actions: model.actions,
    trigger: trigger && $('.chat-head').contains(trigger) && trigger.matches('button') ? trigger : null,
  };
  $('#btn-chat-actions').setAttribute('aria-expanded', 'true');
  $('#chat-header-menu-title').textContent = model.title;
  $('#btn-chat-actions').setAttribute('aria-expanded', 'true');
  $('#chat-header-menu-actions').innerHTML = model.actions.map(action => {
    const [label, icon] = chatHeaderMenuItems[action];
    // One label carries the count of what it would show, so it is built here
    // rather than kept in the table.
    const text = action === 'hidden'
      ? `${t(showHidden(state.active) ? 'Hide hidden messages again' : label)} (${state.hiddenCount})`
      : t(label);
    return menuItemMarkup('data-chat-header-action', action, text, icon);
  }).join('');
  menu.setAttribute('aria-label', `${t('Chat actions')}: ${model.title}`);
  menu.hidden = false;
  placePopupMenu(menu, point, (chatHeaderMenuTarget.trigger || $('.chat-head')).getBoundingClientRect());
  focusMenuFirst(menu);
  return true;
}

// Capture starts only after a trusted confirmation. The browser talks to
// the local core over WebRTC, leaving the IPC pipe free for chat actions.
let outgoingCall = null;

function callablePeer(peer) {
  // Missing or false capability is a privacy hold, not a permission prompt.
  return state.status?.caps?.outgoing_calls === true && !!signedInAccount() &&
    !accountView.changing && !!peer && peer.kind === 'user' && /^user:[1-9]\d*$/.test(peer.key) &&
    !peer.bot && !peer.self && !isDeletedPeer(peer) && peer.key !== savedMessagesKey();
}

function callCurrent(view) {
  return outgoingCall === view && !!view && $('#outgoing-call').open &&
    !accountView.changing && signedInAccount() === view.account && chatMenuScope() === view.scope &&
    state.chatLoad === view.load && state.active === view.peer && callablePeer(peerOf(view.peer));
}

// A pending native camera intent belongs to exactly this outgoing attempt.
// Revocation targets its own scope/ID even if the current account has moved.
function revokeCallCamera(view) {
  if (!view?.cameraIntent) return;
  const body = view.cameraIntent;
  view.cameraIntent = null;
  if (useBridge()) void api('/__shell/camera-revoke', {
    method: 'POST', deadlineMs: 5000, body: JSON.stringify(body),
  }).catch(() => {});
}

function endOutgoingCall(view = outgoingCall, notify = true) {
  if (!view || outgoingCall !== view) return;
  outgoingCall = null;
  revokeCallCamera(view);
  clearTimeout(view.timer);
  view.stream?.getTracks().forEach(track => track.stop());
  view.pc?.close();
  $('#call-remote').srcObject = $('#call-local').srcObject = null;
  $('#outgoing-call').close();
  $('#call-person').textContent = '';
  if (notify && view.sent && view.account === signedInAccount() && view.scope === chatMenuScope()) {
    void api('/api/call/end', { method: 'POST', deadlineMs: 5000,
      body: JSON.stringify({ id: view.id, account: view.account }) }).catch(() => {});
  }
}

function callPhase(payload) {
  const view = outgoingCall;
  if (!callCurrent(view) || payload?.id !== view.id || !view.sent) return;
  const label = { ringing: 'Calling…', connecting: 'Connecting…', connected: 'Connected' }[payload.phase];
  if (label) {
    if (payload.phase === 'connected') clearTimeout(view.timer);
    $('#call-status').textContent = t(label);
    return;
  }
  endOutgoingCall(view, false);
  if (payload.phase === 'failed') toast(t('The call could not connect.'), true);
  else if (payload.phase === 'private') toast(t('Telegram does not allow a direct call with this person.'), true);
  else toast(t('Call ended'));
}

function showOutgoingCall(video) {
  const peer = peerOf(state.active);
  if (outgoingCall || !chatHeaderMenuModel() || !callablePeer(peer) ||
      $('#btn-peer-profile').dataset.peer !== peer.key) return;
  outgoingCall = { peer: peer.key, account: signedInAccount(), scope: chatMenuScope(), load: state.chatLoad, video };
  $('#call-kind').textContent = t(video ? 'Video call' : 'Voice call');
  $('#call-person').textContent = peerTitle(peer, t('Unnamed'));
  $('#call-status').textContent = t('Direct calls can reveal your IP address to the other person. Telegram relay calls are unavailable.');
  $('#call-stage').hidden = $('#call-mute').hidden = $('#call-camera').hidden = true;
  $('#call-start').hidden = false;
  $('#call-end').textContent = t('Cancel');
  $('#outgoing-call').showModal();
}

async function startOutgoingCall(view) {
  if (!callCurrent(view) || view.started) return;
  view.started = true;
  $('#call-start').hidden = true;
  $('#call-status').textContent = t('Preparing devices…');
  $('#call-end').textContent = t('End call');
  try {
    view.id = crypto.randomUUID();
    if (view.video && useBridge()) {
      const scope = accountView.snapshot?.scope || '';
      if (!/^[a-f0-9]{32}$/i.test(scope)) throw new Error('camera account scope unavailable');
      const intent = { id: view.id, account: view.account, peer: view.peer, video: true };
      view.cameraIntent = { intent, scope };
      // A real core attests eligible current account/peer first. The native
      // host observes that exact reply and requires its own explicit Yes.
      const preflight = await api('/api/call/camera-intent', {
        method: 'POST', deadlineMs: 10000, body: JSON.stringify(intent),
      });
      if (!callCurrent(view)) { revokeCallCamera(view); return; }
      if (preflight?.camera_intent !== true || preflight.id !== view.id ||
          preflight.account !== view.account || preflight.peer !== view.peer) throw new Error('camera intent unavailable');
      const consent = await api('/__shell/camera-consent', {
        method: 'POST', deadlineMs: 65000, body: JSON.stringify({...view.cameraIntent, lang: LANG === 'ar' ? 'ar' : 'en'}),
      });
      if (!callCurrent(view)) { revokeCallCamera(view); return; }
      if (consent?.ok !== true) throw new Error('camera consent refused');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: view.video && { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { max: 24 } },
    });
    revokeCallCamera(view);
    if (!callCurrent(view)) {
      stream.getTracks().forEach(t => t.stop());
      endOutgoingCall(view);
      return;
    }
    view.stream = stream;
    const pc = view.pc = new RTCPeerConnection({ iceServers: [] });
    const remote = new MediaStream();
    $('#call-remote').controls = false;
    $('#call-remote').srcObject = remote;
    $('#call-stage').hidden = $('#call-camera').hidden = !view.video;
    if (view.video) $('#call-local').srcObject = stream;
    $('#call-mute').hidden = false;
    $('#call-mute').textContent = t('Mute');
    $('#call-camera').textContent = t('Turn off camera');
    pc.ontrack = event => {
      if (!callCurrent(view)) return;
      remote.addTrack(event.track);
      $('#call-remote').play().catch(() => {
        if (!callCurrent(view)) return;
        $('#call-stage').hidden = false;
        $('#call-remote').controls = true;
      });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && callCurrent(view)) endOutgoingCall(view);
    };
    for (const track of stream.getTracks()) {
      track.onended = () => endOutgoingCall(view);
      pc.addTrack(track, stream);
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (!callCurrent(view)) { endOutgoingCall(view); return; }
    view.sent = true;
    view.timer = setTimeout(() => {
      if (callCurrent(view)) toast(t('The call could not connect.'), true);
      endOutgoingCall(view);
    }, 75000);
    $('#call-status').textContent = t('Connecting…');
    const answer = await api('/api/call', { method: 'POST', deadlineMs: 12000,
      body: JSON.stringify({ id: view.id, peer: view.peer, account: view.account, video: view.video, offer: offer.sdp }) });
    if (!callCurrent(view)) { endOutgoingCall(view); return; }
    if (answer?.id !== view.id || !answer.sdp) throw new Error('missing local media answer');
    await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
  } catch {
    if (callCurrent(view)) toast(t(view.stream ? 'The call could not connect.' : 'Check microphone and camera permissions.'), true);
    endOutgoingCall(view);
  }
}

function bindOutgoingCalls() {
  const dialog = $('#outgoing-call');
  dialog.addEventListener('cancel', e => { e.preventDefault(); endOutgoingCall(); });
  dialog.addEventListener('close', () => { if (!dialog.open) endOutgoingCall(); });
  window.addEventListener('pagehide', () => endOutgoingCall());
  for (const video of [false, true]) {
    $(video ? '#btn-video-call' : '#btn-voice-call').addEventListener('click', e => {
      if (e.isTrusted) showOutgoingCall(video);
    });
  }
  $('#call-end').addEventListener('click', () => endOutgoingCall());
  $('#call-start').addEventListener('click', e => { if (e.isTrusted) void startOutgoingCall(outgoingCall); });
  for (const camera of [false, true]) {
    const button = $(camera ? '#call-camera' : '#call-mute');
    button.addEventListener('click', e => {
      if (!e.isTrusted || !callCurrent(outgoingCall)) return;
      const track = outgoingCall.stream?.getTracks().find(t => t.kind === (camera ? 'video' : 'audio'));
      if (!track) return;
      track.enabled = !track.enabled;
      button.textContent = camera ? t(track.enabled ? 'Turn off camera' : 'Turn on camera') : t(track.enabled ? 'Mute' : 'Unmute');
    });
  }
}

function bindChatHeaderMenu() {
  bindOutgoingCalls();
  const header = $('.chat-head');
  const menu = $('#chat-header-menu');
  const more = $('#btn-chat-actions');
  more.addEventListener('pointerdown', event => {
    // Keep focus on the open menu until click. Otherwise focusout closes it
    // and the same click immediately opens it again.
    if (chatHeaderMenuTarget && event.button === 0) event.preventDefault();
  });
  more.addEventListener('click', event => {
    if (!event.isTrusted) return;
    if (chatHeaderMenuTarget) closeChatHeaderMenu(true);
    else showChatHeaderMenu(more, null);
  });
  header.addEventListener('contextmenu', event => {
    if (!event.isTrusted || window.getSelection()?.isCollapsed === false) return;
    if (event.target.closest('input, textarea, select, a, [contenteditable]:not([contenteditable="false"])')) return;
    if (showChatHeaderMenu(event.target.closest('button'), { x: event.clientX, y: event.clientY })) event.preventDefault();
  });
  header.addEventListener('keydown', event => {
    if (!event.isTrusted || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
    if (window.getSelection()?.isCollapsed === false) return;
    if (showChatHeaderMenu(event.target, null)) event.preventDefault();
  });
  menu.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const button = event.target.closest('[data-chat-header-action]');
    if (!button) return;
    const action = button.dataset.chatHeaderAction;
    const target = chatHeaderMenuTarget;
    const model = chatHeaderMenuCurrent(target) ? chatHeaderMenuModel() : null;
    const allowed = Boolean(model && target.actions.includes(action) && model.actions.includes(action));
    closeChatHeaderMenu(true);
    if (!allowed) return;
    if (action === 'copy_name') {
      if (!navigator.clipboard?.writeText) { toast(t('Could not copy'), true); return; }
      navigator.clipboard.writeText(target.title).then(() => {
        if (chatHeaderMenuCurrent(target)) toast(t('Copied'));
      }, () => toast(t('Could not copy'), true));
      return;
    }
    if (action === 'profile') { void openPeerProfile(); return; }
    if (action === 'search') { if (state.active) openSearch(state.active); return; }
    if (action === 'scheduled') { openScheduled(target); return; }
    if (action === 'members') { openMembers(target); return; }
    if (action === 'join_requests') { openJoinRequests(target); return; }
    if (action === 'vault') { void openVault(state.active); return; }
    if (action === 'archive' || action === 'unarchive') { void runArchive(target, action); return; }
    if (action === 'reload') reloadCurrentHistory();
    if (action === 'hidden') toggleHiddenShown();
    if (action === 'jump_start') void jumpToBeginning(target);
  });
  bindPopupMenuKeys(menu, restore => closeChatHeaderMenu(restore));
  document.addEventListener('pointerdown', event => {
    if (chatHeaderMenuTarget && !menu.contains(event.target) && !more.contains(event.target)) closeChatHeaderMenu(false);
  });
  document.addEventListener('contextmenu', event => {
    if (chatHeaderMenuTarget && !menu.contains(event.target) && !header.contains(event.target)) closeChatHeaderMenu(false);
  });
  window.addEventListener('resize', () => closeChatHeaderMenu(true));
}

/* ---------- conversation ---------- */

// maybeSendTyping tells Telegram you are typing, at most once every few
// seconds, so a long message does not spam the API.
let lastTypingAt = 0;
function maybeSendTyping() {
  if (!state.active || state.editing || state.active === savedMessagesKey()) return;
  const now = Date.now();
  if (now - lastTypingAt < 4000) return;
  lastTypingAt = now;
  api('/api/typing', { method: 'POST', body: JSON.stringify({ peer: state.active }) }).catch(() => {});
}

// typingLabel turns a typing update into the subtitle shown in the chat header.
function typingLabel(action) {
  switch (action) {
    case 'recording': return t('recording a voice message…');
    case 'uploading': return t('sending a file…');
    case 'sticker': return t('choosing a sticker…');
    case 'cancel': return '';
    default: return t('typing…');
  }
}

function draftKey() {
  return profileKey('uno-draft:' + (state.active || ''));
}

let pendingDraftSave = null;
let pendingServerDraft = null;
let draftSignOutPending = false;
// Draft writes for one chat go to the server one at a time, in order. A clear
// waits for any save already on the wire, so a slow save cannot finish after
// the clear and put the sent text back; a draft typed after the send runs
// after the clear.
const serverDraftQueue = new Map();

// Every draft written in a chat moves that chat's generation on. A send records
// the generation it started under, so its clear can tell whether anything was
// typed there since - which a text comparison cannot see when the replacement
// repeats the sent text, and which the composer cannot show once the user has
// moved to another chat.
const draftGenerations = new Map();

function draftGeneration(peer) {
  return draftGenerations.get(peer || '') || 0;
}

function noteDraftGeneration(peer) {
  const key = peer || '';
  draftGenerations.set(key, draftGeneration(key) + 1);
}

function queueServerDraft(peer, text, entities, allowed) {
  // The spans are the ones captured with the text, never the composer's state
  // when the queue drains: a draft must come back exactly as it was left.
  const spans = Array.isArray(entities) ? entities : [];
  const prior = serverDraftQueue.get(peer) || Promise.resolve();
  const next = prior.catch(() => {})
    .then(() => {
      // Checked again when the write actually runs: a request queued behind a
      // slow save may have waited through an account switch or new typing.
      if (allowed && !allowed()) return;
      return api('/api/draft', { method: 'POST', body: JSON.stringify({ peer, text, entities: spans }) });
    });
  serverDraftQueue.set(peer, next);
  void next.catch(() => {}).then(() => {
    if (serverDraftQueue.get(peer) === next) serverDraftQueue.delete(peer);
  });
  return next;
}

function cancelDraftSave() {
  if (pendingDraftSave) clearTimeout(pendingDraftSave.timer);
  pendingDraftSave = null;
}

function cancelServerDraft() {
  if (pendingServerDraft) clearTimeout(pendingServerDraft.timer);
  pendingServerDraft = null;
}

function flushDraftSave() {
  const draft = pendingDraftSave;
  cancelDraftSave();
  if (!draft || accountView.changing || state.editing || state.searchTarget ||
      draft.peer !== state.active || draft.load !== state.chatLoad ||
      draft.account !== signedInAccount() || draft.scope !== chatMenuScope() ||
      draft.key !== draftKey()) return;
  saveDraft();
}

function scheduleDraftSave() {
  cancelDraftSave();
  // The input event is the moment the draft became newer, not the 250ms
  // autosave: a send that resolves in between must still see it.
  noteDraftGeneration(state.active);
  const account = signedInAccount();
  if (!state.active || !account || state.editing || state.searchTarget || accountView.changing || draftSignOutPending) return;
  const draft = { peer: state.active, load: state.chatLoad, account, scope: chatMenuScope(), key: draftKey() };
  draft.timer = setTimeout(() => { if (pendingDraftSave === draft) flushDraftSave(); }, 250);
  pendingDraftSave = draft;
}

// The server-side half of a draft (messages.saveDraft): the text is sent on a
// slower debounce so the other devices see what is being written. It is bound
// to the account and scope it was typed under, never to the next account, and
// it is best-effort: an offline core or a refused draft leaves the local copy
// in place without a toast mid-sentence.
function scheduleServerDraft(text) {
  cancelServerDraft();
  const account = signedInAccount(), scope = chatMenuScope();
  if (!state.active || !account || !scope || state.editing || state.searchTarget || accountView.changing || draftSignOutPending) return;
  const item = { peer: state.active, account, scope, text, entities: draftFormatOf(state.active, text) };
  item.timer = setTimeout(() => { if (pendingServerDraft === item) void flushServerDraft(item); }, 1200);
  pendingServerDraft = item;
}

async function flushServerDraft(item) {
  if (pendingServerDraft === item) pendingServerDraft = null;
  const allowed = () => !accountView.changing && !draftSignOutPending &&
    item.account === signedInAccount() && item.scope === chatMenuScope();
  if (!allowed()) return;
  try {
    await queueServerDraft(item.peer, item.text, item.entities, allowed);
  } catch (e) { /* best effort; the local draft is kept */ }
}

function storedDraftFor(peer) {
  try { return localStorage.getItem(profileKey('uno-draft:' + (peer || ''))) || ''; } catch (e) { return ''; }
}

// A confirmed send ends the draft on Telegram too: the server copy is cleared by
// an empty draft for the chat the message went to. It runs only once the send
// has actually gone (a refused send keeps the draft), and never when the chat
// already holds a newer draft the user typed while the send was pending. It is
// ordered behind any save already on the wire, so that save cannot finish after
// the clear and restore the sent text.
//
// `sent` is what the send captured when it started: the account, the scope and
// the draft generation of that moment. Reading the account again here would
// hand the clear to whoever signed in while the send was on the wire.
function clearServerDraft(peer, sent) {
  if (!peer) return;
  const account = sent ? sent.account : signedInAccount();
  const scope = sent ? sent.scope : chatMenuScope();
  const generation = sent ? sent.generation : draftGeneration(peer);
  if (!account || !scope || accountView.changing || draftSignOutPending) return;
  const hasNewerDraft = () => draftGeneration(peer) !== generation ||
    (peer !== state.active && storedDraftFor(peer) !== '');
  if (hasNewerDraft()) return;
  if (pendingServerDraft && pendingServerDraft.peer === peer) cancelServerDraft();
  const allowed = () => !accountView.changing && !draftSignOutPending &&
    account === signedInAccount() && scope === chatMenuScope() && !hasNewerDraft();
  void queueServerDraft(peer, '', [], allowed).catch(() => {});
}

function saveDraft() {
  cancelDraftSave();
  if (!state.active || state.editing || draftSignOutPending) return;
  const text = $('#composer').value;
  // An empty save is a navigation, not a draft the user wrote; only real text
  // counts as newer than a send that is still in flight.
  if (text.trim()) noteDraftGeneration(state.active);
  try {
    if (text.trim()) localStorage.setItem(draftKey(), text);
    else localStorage.removeItem(draftKey());
    if (!accountView.changing) refreshRowPreview(state.active);
  } catch (e) { /* storage can be full or blocked; drafts are best effort */ }
  if (!accountView.changing && !state.searchTarget) scheduleServerDraft(text);
}

function restoreDraft() {
  const box = $('#composer');
  box.value = '';
  if (!state.active) return;
  try {
    const text = localStorage.getItem(draftKey());
    if (text) {
      box.value = text;
      box.style.height = 'auto';
      box.style.height = Math.min(box.scrollHeight, 160) + 'px';
    }
  } catch (e) { /* ignore */ }
  composerBefore = box.value;
  // The restored text is the one the draft's spans were measured against; any
  // that no longer fit are dropped here rather than drawn on this draft.
  setComposerFormat(draftFormatOf(state.active, box.value));
  renderComposerMirror();
  // The row is painted from here as well as from the count: opening a chat with
  // a saved draft restores the text without the person touching the composer,
  // and a row that waits for a keystroke would show the wrong control until
  // they typed and deleted something.
  updateComposerCount();
}

// The picker's own data: a local set, grouped the way the tabs draw it. No
// API call, no network, nothing to sync, works offline.
const EMOJI_GROUPS = [
  { id: 'faces', label: 'Faces', items: ('😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤗 🤭 🤔 🤐 😐 😑 😶 ' +
  '😏 😒 🙄 😬 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 ' +
  '🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖 😺 😸 😹 😻 ').split(' ') },
  { id: 'people', label: 'Hands and hearts', items: ('👍 👎 👌 ✌️ 🤞 🤟 🤘 👊 ✊ 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 💪 🦾 👀 🧠 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 ').split(' ') },
  { id: 'things', label: 'Things', items: ('🔥 ✨ 🎉 🎊 💯 ⚡ 💥 ✅ ❌ ⭐ 🌟 🌈 ☀️ 🌙 ☕ 🍕 🍔 🍟 🍰 🎂 🍺 🍷 🎵 🎧 📎 📌 🔗 📷 🎮 🏆 🚀').split(' ') },
];
const EMOJI = EMOJI_GROUPS.flatMap((group) => group.items);
// The hand shapes that carry a skin tone, and the five modifiers after the
// default one. A tone is appended to the base glyph, never to the variation
// selector, which is why the selector is stripped first.
const EMOJI_TONED = new Set(['\u{1F44D}', '\u{1F44E}', '\u{1F44C}', '\u{270C}\u{FE0F}', '\u{1F91E}', '\u{1F91F}', '\u{1F918}', '\u{1F44A}', '\u{270A}', '\u{1F91B}', '\u{1F91C}', '\u{1F44F}', '\u{1F64C}', '\u{1F450}', '\u{1F932}', '\u{1F91D}', '\u{1F64F}', '\u{1F4AA}']);
const EMOJI_TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
// Each tone needs its own name. Six buttons all called "Skin tone" are six
// identical controls to a screen reader, and on a platform with no colour emoji
// font they draw as six identical boxes. The order is the array's.
const EMOJI_TONE_NAMES = ['Default', 'Light', 'Light medium', 'Medium', 'Medium dark', 'Dark'];
// The shortcode table is declared further down the file, so the name map is
// built on first use rather than at load time.
let emojiNameMap = null;
function emojiNames() {
  if (emojiNameMap) return emojiNameMap;
  emojiNameMap = new Map();
  for (const [name, char] of Object.entries(EMOJI_SHORTCODES)) {
    if (!emojiNameMap.has(char)) emojiNameMap.set(char, []);
    emojiNameMap.get(char).push(name);
  }
  return emojiNameMap;
}
let emojiTab = 'recent';
let emojiQuery = '';
let emojiTone = localStorage.getItem(profileKey('emoji-tone')) || '';
function emojiRecents() {
  try {
    const list = JSON.parse(localStorage.getItem(profileKey('emoji-recents')) || '[]');
    return Array.isArray(list) ? list.filter((char) => typeof char === 'string' && EMOJI.includes(char)) : [];
  } catch { return []; }
}
function rememberEmoji(char) {
  const next = [char, ...emojiRecents().filter((seen) => seen !== char)].slice(0, 24);
  localStorage.setItem(profileKey('emoji-recents'), JSON.stringify(next));
}
function tonedEmoji(char) {
  return emojiTone && EMOJI_TONED.has(char) ? char.replace(/\uFE0F$/, '') + emojiTone : char;
}
function emojiButtons() {
  return [...$('#emoji-body').querySelectorAll('button[data-emoji]')];
}
function emojiMatches(query) {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return null;
  return EMOJI.filter((char) => (emojiNames().get(char) || []).some((name) => name.includes(wanted)));
}
function paintEmoji() {
  const searching = emojiQuery.trim().length > 0;
  const tabs = [{ id: 'recent', label: t('Recent'), items: emojiRecents() }]
    .filter((tab) => tab.items.length)
    .concat(EMOJI_GROUPS.map((group) => ({ id: group.id, label: t(group.label), items: group.items })));
  if (!tabs.some((tab) => tab.id === emojiTab)) emojiTab = tabs[0].id;
  const strip = $('#emoji-tabs');
  strip.hidden = searching;
  strip.innerHTML = tabs.map((tab) =>
    `<button type="button" role="tab" tabindex="${tab.id === emojiTab ? '0' : '-1'}" data-emoji-tab="${tab.id}" aria-controls="emoji-body" aria-selected="${String(tab.id === emojiTab)}">${esc(tab.label)}</button>`).join('');
  const items = searching ? emojiMatches(emojiQuery) : (tabs.find((tab) => tab.id === emojiTab)?.items || []);
  $('#emoji-body').innerHTML = items.length
    ? items.map((char) => `<button type="button" tabindex="-1" data-emoji="${esc(char)}" aria-label="${esc((emojiNames().get(char) || []).slice(0, 3).join(', ') || char)}">${esc(tonedEmoji(char))}</button>`).join('')
    : `<p class="emoji-empty">${esc(t('No emoji found'))}</p>`;
  const foot = $('#emoji-foot');
  foot.setAttribute('role', 'group');
  foot.setAttribute('aria-label', t('Skin tone'));
  foot.innerHTML = EMOJI_TONES.map((tone, index) =>
    `<button type="button" data-emoji-tone="${index}" aria-pressed="${String(tone === emojiTone)}" aria-label="${esc(t(EMOJI_TONE_NAMES[index]))}" title="${esc(t(EMOJI_TONE_NAMES[index]))}">\u270B${tone}</button>`).join('');
}

// A shortcode is the emoji's name between colons, typed where a word starts:
// ":smi" offers smile, ":tada" offers tada. Telegram Desktop offers the same
// list, and it is the fastest way to an emoji without leaving the keyboard.
// The names are Telegram's, including the two that are not words (:100:, :+1:).
const EMOJI_SHORTCODES = {
  smile: '😄', grinning: '😀', joy: '😂', laughing: '😆', sweat_smile: '😅', rofl: '🤣',
  slight_smile: '🙂', upside_down: '🙃', wink: '😉', blush: '😊', innocent: '😇',
  heart_eyes: '😍', star_struck: '🤩', kissing_heart: '😘', yum: '😋',
  stuck_out_tongue: '😛', zany: '🤪', hugs: '🤗', thinking: '🤔', neutral_face: '😐',
  expressionless: '😑', no_mouth: '😶', smirk: '😏', unamused: '😒', roll_eyes: '🙄',
  grimacing: '😬', relieved: '😌', pensive: '😔', sleepy: '😪', sleeping: '😴',
  mask: '😷', nauseated: '🤢', dizzy_face: '😵', exploding_head: '🤯', cowboy: '🤠',
  partying: '🥳', sunglasses: '😎', nerd: '🤓', monocle: '🧐', confused: '😕',
  worried: '😟', slightly_frowning: '🙁', open_mouth: '😮', hushed: '😯',
  astonished: '😲', flushed: '😳', pleading: '🥺', fearful: '😨', cold_sweat: '😰',
  cry: '😢', sob: '😭', scream: '😱', angry: '😠', rage: '😡',
  skull: '💀', poop: '💩', clown: '🤡', ghost: '👻', alien: '👽', robot: '🤖',
  heart: '❤️', orange_heart: '🧡', yellow_heart: '💛', green_heart: '💚',
  blue_heart: '💙', purple_heart: '💜', black_heart: '🖤', broken_heart: '💔',
  thumbsup: '👍', '+1': '👍', thumbsdown: '👎', ok_hand: '👌', victory: '✌️',
  crossed_fingers: '🤞', muscle: '💪', clap: '👏', raised_hands: '🙌', pray: '🙏',
  handshake: '🤝', eyes: '👀',
  fire: '🔥', sparkles: '✨', tada: '🎉', confetti: '🎊', '100': '💯', zap: '⚡',
  boom: '💥', white_check_mark: '✅', x: '❌', star: '⭐', rainbow: '🌈',
  sunny: '☀️', moon: '🌙', coffee: '☕', pizza: '🍕', hamburger: '🍔', fries: '🍟',
  cake: '🍰', birthday: '🎂', beer: '🍺', wine: '🍷', notes: '🎵',
  headphones: '🎧', paperclip: '📎', pushpin: '📌', link: '🔗', camera: '📷',
  video_game: '🎮', trophy: '🏆', rocket: '🚀',
};
const SHORTCODE_MAX = 8;
let shortcodePicks = [];
let shortcodePick = 0;
let shortcodeAt = null;

// The name being typed ends at the caret and starts at a colon that begins a
// word. Both halves matter: ":smile" after a space is a shortcode, the colon in
// "http://" and in "10:30" is punctuation, and a list that opens on either is a
// list in the way of typing.
function shortcodeToken(value, caret) {
  const before = value.slice(0, caret);
  const found = /(^|\s):([a-z0-9_+-]{2,32})$/i.exec(before);
  if (!found) return null;
  return { start: found.index + found[1].length, end: caret, name: found[2].toLowerCase() };
}

function closeShortcode() {
  const list = $('#shortcode-pop');
  shortcodePicks = [];
  shortcodePick = 0;
  shortcodeAt = null;
  if (list) { list.hidden = true; list.textContent = ''; }
}

function paintShortcodeList() {
  const list = $('#shortcode-pop');
  if (!list) return;
  list.innerHTML = shortcodePicks.map((name, i) => `<button type="button" role="option" aria-selected="${i === shortcodePick}" data-shortcode="${esc(name)}" tabindex="-1"><span class="shortcode-emoji">${EMOJI_SHORTCODES[name]}</span><span class="shortcode-name">:${esc(name)}:</span></button>`).join('');
}

// The order is the order a person wants: the exact name first, then the names
// that start with what was typed, then the ones that merely contain it.
function updateShortcodeSuggest() {
  const box = $('#composer');
  const list = $('#shortcode-pop');
  if (!box || !list || state.selectMode) return closeShortcode();
  const token = shortcodeToken(box.value, box.selectionStart ?? box.value.length);
  if (!token) return closeShortcode();
  const names = Object.keys(EMOJI_SHORTCODES);
  const picks = [
    ...names.filter((n) => n === token.name),
    ...names.filter((n) => n !== token.name && n.startsWith(token.name)),
    ...names.filter((n) => !n.startsWith(token.name) && n.includes(token.name)),
  ].slice(0, SHORTCODE_MAX);
  if (!picks.length) return closeShortcode();
  const same = shortcodeAt && shortcodeAt.start === token.start && shortcodeAt.end === token.end;
  shortcodeAt = token;
  shortcodePicks = picks;
  if (!same || shortcodePick >= picks.length) shortcodePick = 0;
  paintShortcodeList();
  list.hidden = false;
}

// The name goes and the emoji takes its place: the colon that opened it is
// part of what was typed, so it goes too.
function acceptShortcode(index = shortcodePick) {
  const box = $('#composer');
  const name = shortcodePicks[index];
  if (!box || !name || !shortcodeAt) return false;
  const emoji = EMOJI_SHORTCODES[name];
  const { start, end } = shortcodeAt;
  box.value = box.value.slice(0, start) + emoji + box.value.slice(end);
  const caret = start + emoji.length;
  box.setSelectionRange(caret, caret);
  closeShortcode();
  box.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function moveShortcode(delta) {
  if (!shortcodePicks.length) return;
  shortcodePick = (shortcodePick + delta + shortcodePicks.length) % shortcodePicks.length;
  paintShortcodeList();
}

// Stickers: the packs the account has installed, one pack drawn at a time, and
// a send by reference. The page never sees an access hash or a file reference:
// it names a pack and a document by id, and the core holds what Telegram needs.
let stickerCurrent = null;
let stickerPacks = [];
let stickerOpenSet = 0;
// Pictures are kept per document id, not per pack: switching back to a pack
// that was already drawn costs no request, and a theme change repaints the same
// bytes rather than asking again.
const stickerArt = new Map();

function closeStickers(restore = false) {
  stickerCurrent = null;
  const pop = $('#sticker-pop');
  if (pop.hidden) return;
  pop.hidden = true;
  const trigger = $('#btn-sticker');
  trigger.setAttribute('aria-expanded', 'false');
  if (restore) trigger.focus({ preventScroll: true });
}

function stickerStatus(text) {
  const line = $('#sticker-status');
  line.textContent = text || '';
  line.hidden = !text;
}

function stickerButtons() {
  return [...$('#sticker-body').querySelectorAll('button[data-sticker-doc]')];
}

function paintStickerPacks() {
  const strip = $('#sticker-packs');
  strip.hidden = stickerPacks.length === 0;
  strip.innerHTML = stickerPacks.map((pack) => `<button type="button" role="tab" tabindex="${pack.id === stickerOpenSet ? '0' : '-1'}" data-sticker-set="${esc(String(pack.id))}" aria-controls="sticker-body" aria-selected="${String(pack.id === stickerOpenSet)}" title="${esc(pack.title)}">${esc(pack.title)}</button>`).join('');
}

function paintStickerGrid(docs) {
  const body = $('#sticker-body');
  if (!docs.length) {
    body.innerHTML = `<p class="sticker-empty">${esc(t('This pack has no stickers.'))}</p>`;
    return;
  }
  body.innerHTML = docs.map((doc) => {
    const art = stickerArt.get(String(doc.doc));
    const name = doc.alt || t('Sticker');
    const inner = art && art.data
      ? `<img src="data:${esc(art.mime)};base64,${art.data}" alt="" draggable="false" />`
      : `<span class="sticker-missing" aria-hidden="true"></span>`;
    return `<button type="button" tabindex="-1" data-sticker-doc="${esc(String(doc.doc))}" aria-label="${esc(name)}" title="${esc(name)}">${inner}</button>`;
  }).join('');
}

// One request for the pictures a pack needs, in the order they are drawn, and
// what the core defers is asked for once more rather than left blank.
async function loadStickerArt(docs) {
  const wanted = docs.map((doc) => String(doc.doc)).filter((id) => !stickerArt.has(id));
  for (let start = 0; start < wanted.length; start += 40) {
    const batch = wanted.slice(start, start + 40);
    if (!batch.length) break;
    let reply;
    try {
      reply = await api(`/api/sticker?doc=${batch.map(encodeURIComponent).join(',')}`);
    } catch {
      return;
    }
    const found = reply?.stickers || {};
    for (const id of batch) {
      const one = Object.hasOwn(found, id) ? found[id] : { error: 'not available' };
      stickerArt.set(id, one);
    }
  }
}

async function openStickerSet(id) {
  stickerOpenSet = id;
  paintStickerPacks();
  stickerStatus('');
  const body = $('#sticker-body');
  body.innerHTML = `<p class="sticker-empty">${esc(t('Loading stickers…'))}</p>`;
  let docs = [];
  try {
    const reply = await api(`/api/sticker-set?set=${encodeURIComponent(String(id))}`);
    docs = Array.isArray(reply?.stickers) ? reply.stickers : [];
  } catch (err) {
    body.innerHTML = `<p class="sticker-empty">${esc(err.message)}</p>`;
    return;
  }
  if ($('#sticker-pop').hidden || stickerOpenSet !== id) return;
  paintStickerGrid(docs);
  await loadStickerArt(docs);
  if ($('#sticker-pop').hidden || stickerOpenSet !== id) return;
  paintStickerGrid(docs);
}

async function openStickers() {
  const body = $('#sticker-body');
  body.innerHTML = `<p class="sticker-empty">${esc(t('Loading stickers…'))}</p>`;
  try {
    const reply = await api('/api/stickers');
    stickerPacks = Array.isArray(reply?.packs) ? reply.packs : [];
  } catch (err) {
    stickerPacks = [];
    paintStickerPacks();
    body.innerHTML = `<p class="sticker-empty">${esc(err.message)}</p>`;
    return;
  }
  if ($('#sticker-pop').hidden) return;
  if (!stickerPacks.length) {
    paintStickerPacks();
    body.innerHTML = `<p class="sticker-empty">${esc(t('No sticker packs yet. Add one from a sticker link and it appears here.'))}</p>`;
    return;
  }
  const remembered = Number(localStorage.getItem(profileKey('sticker-pack')) || 0);
  const open = stickerPacks.some((pack) => pack.id === remembered) ? remembered : stickerPacks[0].id;
  await openStickerSet(open);
}

// A sticker is sent as it is: no caption, no upload. The bubble appears only
// when the core says it went, so a failure leaves no sticker-shaped hole in the
// conversation, and the reason is said in the panel the person is looking at.
async function sendSticker(docID) {
  const peer = state.active;
  const current = textSendView(peer);
  if (!current) return closeStickers();
  const button = $('#sticker-body').querySelector(`button[data-sticker-doc="${CSS.escape(String(docID))}"]`);
  if (button) button.disabled = true;
  stickerStatus('');
  try {
    const data = await api('/api/send-sticker', {
      method: 'POST',
      body: JSON.stringify({ peer, doc: Number(docID), silent: state.silent === true }),
    });
    if (!current()) return;
    const message = data?.message?.peer_key === peer ? data.message : null;
    closeStickers(true);
    if (message) {
      state.messages.push(message);
      state.pinBottom = true;
      renderMessages();
      touchDialog(peer, message);
    }
  } catch (err) {
    if (button) button.disabled = false;
    stickerStatus(err.message);
  }
}

let emojiCurrent = null;

function closeEmoji(restore = false) {
  emojiCurrent = null;
  const pop = $('#emoji-pop');
  if (pop.hidden) return;
  pop.hidden = true;
  const trigger = $('#btn-emoji');
  trigger.setAttribute('aria-expanded', 'false');
  if (restore) trigger.focus({ preventScroll: true });
}

function renderEmoji() {
  const pop = $('#emoji-pop');
  if (pop.dataset.ready) { paintEmoji(); return; }
  pop.dataset.ready = '1';
  paintEmoji();
  pop.addEventListener('click', (ev) => {
    const tab = ev.target.closest('[data-emoji-tab]');
    if (tab) {
      emojiTab = tab.dataset.emojiTab;
      emojiQuery = '';
      $('#emoji-search').value = '';
      paintEmoji();
      emojiButtons()[0]?.focus({ preventScroll: true });
      return;
    }
    const tone = ev.target.closest('[data-emoji-tone]');
    if (tone) {
      emojiTone = EMOJI_TONES[Number(tone.dataset.emojiTone)] || '';
      if (emojiTone) localStorage.setItem(profileKey('emoji-tone'), emojiTone);
      else localStorage.removeItem(profileKey('emoji-tone'));
      paintEmoji();
      return;
    }
    const b = ev.target.closest('button[data-emoji]');
    if (!b) return;
    if (!emojiCurrent?.()) return closeEmoji();
    rememberEmoji(b.dataset.emoji);
    closeEmoji();
    insertAtCursor($('#composer'), tonedEmoji(b.dataset.emoji));
    saveDraft();
  });
  $('#emoji-search').addEventListener('input', (event) => {
    emojiQuery = event.target.value;
    paintEmoji();
  });
  // Arrow keys follow the actual CSS grid, including after a resize and after
  // the tab or the search repainted it. Native button activation inserts an
  // emoji; Tab leaves the entire picker.
  pop.addEventListener('keydown', (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const tab = event.target.closest('[data-emoji-tab]');
    if (tab) {
      // One category is in the Tab order at a time and the arrows move between
      // them without leaving the strip, so a keyboard user is not stuck on the
      // category the picker happened to open on. Down enters the grid and Up
      // from its top row comes back here.
      const strip = $('#emoji-tabs');
      const tabs = [...strip.querySelectorAll('[data-emoji-tab]')];
      const at = tabs.indexOf(tab);
      const step = getComputedStyle(strip).direction === 'rtl' ? -1 : 1;
      let to;
      switch (event.key) {
        case 'Home': to = 0; break;
        case 'End': to = tabs.length - 1; break;
        case 'ArrowRight': to = at + step; break;
        case 'ArrowLeft': to = at - step; break;
        case 'ArrowDown':
          event.preventDefault();
          emojiButtons()[0]?.focus();
          return;
        default: return;
      }
      const wanted = tabs[to];
      if (!wanted) return;
      event.preventDefault();
      emojiTab = wanted.dataset.emojiTab;
      emojiQuery = '';
      $('#emoji-search').value = '';
      paintEmoji();
      [...$('#emoji-tabs').querySelectorAll('[data-emoji-tab]')]
        .find((el) => el.dataset.emojiTab === emojiTab)?.focus();
      return;
    }
    const buttons = emojiButtons();
    const i = buttons.indexOf(event.target);
    if (i < 0) return;
    const style = getComputedStyle($('#emoji-body'));
    const columns = style.gridTemplateColumns.split(' ').length;
    const forward = style.direction === 'rtl' ? -1 : 1;
    let next;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      case 'ArrowUp': next = i - columns; break;
      case 'ArrowDown': next = i + columns; break;
      case 'ArrowLeft': next = i - forward; break;
      case 'ArrowRight': next = i + forward; break;
      default: return;
    }
    event.preventDefault();
    // Don't wrap a horizontal move onto another row.
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
        buttons[next]?.offsetTop !== event.target.offsetTop) return;
    // Up out of the top row belongs to the category strip, not to nothing.
    if (event.key === 'ArrowUp' && next < 0) {
      $('#emoji-tabs [aria-selected="true"]')?.focus();
      return;
    }
    buttons[next]?.focus();
  });
}

function insertAtCursor(box, text) {
  const start = box.selectionStart ?? box.value.length;
  const end = box.selectionEnd ?? box.value.length;
  box.value = box.value.slice(0, start) + text + box.value.slice(end);
  const pos = start + text.length;
  box.setSelectionRange(pos, pos);
  box.focus();
}


/* ---------- composer formatting ---------- */
// Formatting lives beside the draft as a list of {t, o, l} in UTF-16 code
// units: the unit the textarea's own selection reports and the unit Telegram
// measures entities in, so nothing here counts characters or runes. An emoji
// is two units on both sides of the wire, which is what keeps a bold word after
// an emoji bold.
const COMPOSER_FORMATS = ['bold', 'italic', 'code', 'pre', 'underline', 'strike', 'spoiler', 'quote'];
// The styles that draw as a box rather than as inline decoration. They are
// drawn once for a whole run of segments; the rest are inline.
const BLOCK_FORMATS = ['pre'];
const draftFormats = new Map();
let editingFormat = [];
let composerBefore = '';

function composerFormat() {
  return state.editing ? editingFormat : draftFormatOf(state.active, $('#composer')?.value || '');
}

// The spans as they are stored, before anything measures them against the
// composer's current text. A deletion shortens the text first and remaps the
// spans afterwards, so reading them through composerFormat() at that moment
// measures the old ranges against the new, shorter text and throws away every
// span the deletion had not yet reached: deleting the leading "a" of "abcde"
// with "de" bold dropped the bold instead of moving it to 2..4 (#397). The
// spans were measured against the text before the change, so that is the text
// they are checked against here; the remapped result is checked against the new
// text once it is known.
function composerFormatMeasured(before, after) {
  const list = state.editing ? editingFormat : (draftFormats.get(draftFormatKey(state.active)) || []);
  // A draft restored after a switch can carry spans that fit the text now in
  // the box while the composer's memory of the previous text is empty, so the
  // longer of the two is what they are checked against. The remap below still
  // runs on every span, and a span that does not fit the new text afterwards is
  // dropped there.
  const room = Math.max(String(before || '').length, String(after || '').length);
  return list.filter((e) => e && e.o >= 0 && e.l > 0 && e.o + e.l <= room);
}

// A format list belongs to a profile and a peer, exactly like the draft it
// describes: two profiles can hold the same peer key, and one profile's bold
// must never land on the other's draft.
function draftFormatKey(peer) {
  return profileKey('uno-fmt:' + (peer || ''));
}

// Spans are only meaningful for the text they were measured against. Given the
// text, a span that no longer fits is dropped rather than carried onto a
// different draft.
function draftFormatOf(peer, text) {
  const key = draftFormatKey(peer);
  const list = draftFormats.get(key) || [];
  if (typeof text !== 'string') return list;
  const fits = list.filter((e) => e && e.o >= 0 && e.l > 0 && e.o + e.l <= text.length);
  if (fits.length !== list.length) {
    if (fits.length) draftFormats.set(key, fits);
    else draftFormats.delete(key);
  }
  return fits;
}

// The composer's text is trimmed on the way out, so a span measured against the
// composer has to be moved onto the text that is actually sent or saved. Only
// the two ends can move: trimming removes whitespace and nothing else.
function entitiesForOutgoing(entities, source, outgoing) {
  const list = Array.isArray(entities) ? entities : [];
  const raw = String(source == null ? '' : source);
  const out = String(outgoing == null ? '' : outgoing);
  if (!list.length || raw === out) return list;
  const lead = raw.length - raw.replace(/^\s+/, '').length;
  const tail = raw.length - raw.replace(/\s+$/, '').length;
  const end = Math.max(lead, raw.length - tail);
  const moved = [];
  for (const e of list) {
    const start = Math.max(e.o, lead);
    const stop = Math.min(e.o + e.l, end);
    if (!(stop > start)) continue;
    moved.push({ t: e.t, o: start - lead, l: stop - start });
  }
  return moved;
}

// Signing out clears this profile's drafts, so it clears the formatting that
// belonged to them as well.
function clearProfileFormats() {
  const marker = profileKey('uno-fmt:');
  for (const key of [...draftFormats.keys()]) {
    if (key.startsWith(marker)) draftFormats.delete(key);
  }
}

function setComposerFormat(list) {
  const clean = (list || []).filter((e) => e && COMPOSER_FORMATS.includes(e.t) && e.o >= 0 && e.l > 0);
  if (state.editing) {
    editingFormat = clean;
  } else if (clean.length) {
    draftFormats.set(draftFormatKey(state.active), clean);
  } else {
    draftFormats.delete(draftFormatKey(state.active));
  }
  renderComposerMirror();
  return clean;
}

function parseComposerEntities(json) {
  let list = [];
  try { list = JSON.parse(json || '[]') || []; } catch (e) { list = []; }
  return (Array.isArray(list) ? list : [])
    .filter((e) => e && COMPOSER_FORMATS.includes(e.t) && e.o >= 0 && e.l > 0)
    .map((e) => ({ t: e.t, o: e.o, l: e.l }));
}

// Where a boundary moves when text is replaced. The start and end of a span
// are mapped differently on purpose: typing at a span's left edge pushes it
// along without growing it, and typing at its right edge does not extend it,
// while typing strictly inside it does.
function composerBoundary(p, start, end, delta, isEnd) {
  if (start === end) {
    const before = isEnd ? p <= start : p < start;
    return before ? p : p + delta;
  }
  if (p <= start) return p;
  if (p >= end) return p + delta;
  return start;
}

function adjustComposerFormat(list, start, end, inserted) {
  const delta = inserted - (end - start);
  const out = [];
  for (const e of list) {
    const o = composerBoundary(e.o, start, end, delta, false);
    const eEnd = composerBoundary(e.o + e.l, start, end, delta, true);
    if (eEnd - o > 0) out.push({ t: e.t, o, l: eEnd - o });
  }
  return out;
}

// The mirror draws the same characters the textarea holds, in the same order
// and with the same metrics, so the two line up while typing - including in
// Arabic, where the browser decides the visual order for both layers from the
// same plaintext text and the same direction.
function renderComposerMirror() {
  const box = $('#composer');
  const mirror = $('#composer-mirror');
  if (!box || !mirror) return;
  // The mirror is a sibling of the textarea, not a wrapper around it, so it is
  // placed over the box the textarea actually occupies: the same border and
  // padding, so the glyphs line up to the pixel.
  mirror.style.left = box.offsetLeft + 'px';
  mirror.style.top = box.offsetTop + 'px';
  mirror.style.width = box.offsetWidth + 'px';
  mirror.style.height = box.offsetHeight + 'px';
  const text = box.value;
  const list = composerFormat()
    .filter((e) => e.o >= 0 && e.l > 0 && e.o + e.l <= text.length)
    .sort((a, b) => a.o - b.o || b.l - a.l);
  // Styles are drawn per segment rather than as open and close tags at the
  // range edges. Two ranges that overlap partially cannot both be expressed as
  // a tag pair without crossing, which is how "abc" bold plus "cde" italic used
  // to draw bold through "de" (#393): every boundary is a segment edge, and a
  // segment is wrapped in exactly the styles covering it, so nothing crosses.
  const points = new Set([0, text.length]);
  for (const e of list) { points.add(e.o); points.add(e.o + e.l); }
  const edges = Array.from(points).filter((p) => p >= 0 && p <= text.length).sort((a, b) => a - b);
  const segments = [];
  for (let i = 0; i < edges.length - 1; i += 1) {
    const from = edges[i];
    const to = edges[i + 1];
    if (to <= from) continue;
    segments.push({
      from,
      to,
      covering: COMPOSER_FORMATS.filter((type) =>
        list.some((e) => e.t === type && e.o <= from && e.o + e.l >= to)),
    });
  }
  // A block style is a box of its own: `pre` has padding, a background and
  // margins. Drawing it once per segment puts a padded box around every styled
  // piece inside a code block, so a partly bold code block came out as several
  // boxes stacked with margins between them. The block is drawn once for the
  // run of consecutive segments that share it, and the inline styles stay
  // inside that one container.
  let out = '';
  for (let i = 0; i < segments.length;) {
    const block = segments[i].covering.filter((type) => BLOCK_FORMATS.includes(type));
    let end = i + 1;
    while (block.length && end < segments.length &&
      BLOCK_FORMATS.every((type) => segments[end].covering.includes(type))) {
      end += 1;
    }
    let inner = '';
    for (let k = i; k < end; k += 1) {
      const piece = segments[k];
      let wrapped = esc(text.slice(piece.from, piece.to));
      const inline = piece.covering.filter((type) => !block.includes(type));
      for (let n = inline.length - 1; n >= 0; n -= 1) {
        wrapped = '<span class="fmt-' + inline[n] + '">' + wrapped + '</span>';
      }
      inner += wrapped;
    }
    for (let n = block.length - 1; n >= 0; n -= 1) {
      inner = '<span class="fmt-' + block[n] + '">' + inner + '</span>';
    }
    out += inner;
    i = end;
  }
  // A trailing newline would collapse in the mirror and leave the last line
  // shorter than the textarea's, so a zero-width space holds the height.
  mirror.innerHTML = text.endsWith('\n') ? out + '\u200b' : out;
  mirror.scrollTop = box.scrollTop;
  mirror.scrollLeft = box.scrollLeft;
}

// The changed span is what differs between the old and new text, found from the
// outside in: an insertion at [start,start) or a replacement of [start,end).
function composerTextChanged() {
  const box = $('#composer');
  if (!box) return;
  const text = box.value;
  const before = composerBefore;
  composerBefore = text;
  if (text !== before) {
    let start = 0;
    const max = Math.min(before.length, text.length);
    while (start < max && before[start] === text[start]) start += 1;
    let endBefore = before.length;
    let endAfter = text.length;
    while (endBefore > start && endAfter > start && before[endBefore - 1] === text[endAfter - 1]) {
      endBefore -= 1;
      endAfter -= 1;
    }
    const list = adjustComposerFormat(composerFormatMeasured(before, text), start, endBefore, endAfter - start);
    const clean = list.filter((e) => e.o + e.l <= text.length);
    if (state.editing) editingFormat = clean;
    else if (clean.length) draftFormats.set(draftFormatKey(state.active), clean);
    else draftFormats.delete(draftFormatKey(state.active));
  }
  renderComposerMirror();
}

// Applying a style over a selection that is already entirely that style takes
// it away, which is what every editor does. Bold over italic is two spans on
// one range, never a nested one.
function applyComposerFormat(type) {
  const box = $('#composer');
  if (!box || box.disabled || !COMPOSER_FORMATS.includes(type)) return false;
  const start = box.selectionStart ?? 0;
  const end = box.selectionEnd ?? 0;
  if (end <= start) return false;
  const list = composerFormat();
  const covered = list.some((e) => e.t === type && e.o <= start && e.o + e.l >= end);
  let next;
  if (covered) {
    next = list.filter((e) => !(e.t === type && e.o <= start && e.o + e.l >= end));
  } else {
    next = list.filter((e) => !(e.t === type && e.o < end && e.o + e.l > start));
    next.push({ t: type, o: start, l: end - start });
  }
  setComposerFormat(next);
  box.focus();
  return true;
}

function composerFormatEntities() {
  return composerFormat().map((e) => ({ t: e.t, o: e.o, l: e.l }));
}

function resetComposerFormat() {
  editingFormat = [];
  draftFormats.delete(draftFormatKey(state.active));
  composerBefore = $('#composer')?.value || '';
  renderComposerMirror();
}

function peerOf(key) {
  return state.peers[key] || state.dialogs.find((d) => d.peer.key === key)?.peer ||
    (key && key === savedMessagesKey() ? { key, kind: 'user', title: t('Saved Messages') } : null);
}

function isDeletedPeer(peer) {
  return peer?.kind === 'user' && peer.deleted === true;
}

function peerTitle(peer, fallback = '') {
  return isDeletedPeer(peer) ? t('Deleted Account') : (peer?.title || fallback);
}

function rememberPeer(peer) {
  const known = state.peers[peer.key];
  if (isDeletedPeer(known)) return known;
  state.peers[peer.key] = peer;
  return peer;
}

function rememberPeers(peers) {
  for (const [key, peer] of Object.entries(peers)) {
    if (peer?.key === key) rememberPeer(peer);
  }
}

function showDeletedPeer(key, redrawDialogs = true) {
  if (!/^user:[1-9]\d*$/.test(key) || state.status?.state !== 'ready' ||
      accountView.changing || isDeletedPeer(state.peers[key])) return;
  const peer = rememberPeer({ key, kind: 'user', deleted: true });
  // A dialog or history snapshot can confirm deletion before the live event.
  // Close and scrub an already-open profile so its pending reply cannot repaint it.
  if (peerProfileView?.peer === key) closePeerProfile();
  const title = peerTitle(peer);
  const row = state.dialogs.find(d => d.peer.key === key);
  if (row) row.peer = peer;
  clearTypingConversation(key);
  if (redrawDialogs && (row || state.dialogs.some(d => d.last?.sender_key === key))) renderDialogs();
  if (state.active === key) renderChatHead(peer);
  if (chatMenuTarget?.peer === key) $('#chat-row-menu-title').textContent = title;
  if (pendingAttachment?.target.peer === key) $('#attachment-destination').textContent = title;
  avatarCache.delete(key);

  // Change only the old identity in visible history. Replacing whole message
  // rows would interrupt audio/video or move the reader's keyboard focus.
  const messages = new Map(state.messages.map(m => [String(m.msg_id), m]));
  const fromDeletedPeer = m => m && !m.out && m.sender_key === key;
  for (const el of $$('#messages .msg')) {
    const m = messages.get(el.dataset.id);
    if (fromDeletedPeer(m)) {
      const avatar = $('.avatar[data-avatar]', el);
      if (avatar?.dataset.avatar === key) avatar.outerHTML = avatarHTML(key, title);
      const sender = $('.sender', el);
      if (sender) sender.textContent = title;
    }
    if (fromDeletedPeer(messages.get(String(m?.reply_to)))) {
      const quote = $('.quote-name', el);
      if (quote) quote.textContent = title;
    }
  }
  const reply = messages.get(String(state.replyTo));
  if (fromDeletedPeer(reply)) renderReplyText(reply);
  for (const hit of $$('#palette-results .hit')) {
    if (hit.dataset.peer !== key && hit.dataset.forwardTo !== key) continue;
    const label = $('.hit-title', hit);
    if (label) label.textContent = title;
  }
}

function statusLabel(peer) {
  if (!peer || peer.kind !== 'user' || isDeletedPeer(peer)) return '';
  // A locale-aware number, because "last seen 7 min ago" is read by the same
  // person who reads the unread badge in Arabic numerals.
  const count = (n) => new Intl.NumberFormat(dateLocale()).format(n);
  switch (peer.status) {
    case 'online': return t('online');
    case 'recently': return t('last seen recently');
    case 'last_week': return t('last seen within a week');
    case 'last_month': return t('last seen within a month');
    case 'offline': {
      if (!peer.status_at) return t('offline');
      const when = new Date(peer.status_at * 1000);
      const mins = Math.round((Date.now() - when.getTime()) / 60000);
      if (mins < 1) return t('last seen just now');
      if (mins < 60) return t('last seen {n} min ago').replace('{n}', count(mins));
      if (mins < 1440) return t('last seen {n} h ago').replace('{n}', count(Math.round(mins / 60)));
      return `${t('last seen')} ${dayOf(peer.status_at).toLowerCase()}`;
    }
    default: return '';
  }
}

function peerSubtitle(peer) {
  if (!peer || isDeletedPeer(peer)) return '';
  // Typing outranks the kind for every ordinary chat, not just a private one:
  // the row already shows it for a group, so a header that kept saying "group"
  // until the next frame arrived contradicted the list beside it. Saved
  // Messages is the one chat where nobody else can be typing.
  const typing = peer.key === savedMessagesKey() ? '' : liveTyping(peer.key);
  if (typing) return typing;
  if (peer.kind === 'user') {
    const st = statusLabel(peer);
    if (st) return st;
    return peer.username ? '@' + peer.username : (peer.phone || 'private chat');
  }
  if (peer.kind === 'channel') return peer.username ? '@' + peer.username : 'channel';
  return 'group';
}

function paintOutgoingCallControls(peer) {
  const canCall = callablePeer(peer);
  $('#btn-voice-call').hidden = $('#btn-video-call').hidden = !canCall;
  if (outgoingCall && (!canCall || outgoingCall.peer !== peer.key)) endOutgoingCall();
}

function renderChatHead(peer) {
  paintOutgoingCallControls(peer);
  // The header is painted for the chat that is now open, so this is the one
  // place that knows a roster on screen belongs to a chat nobody is reading:
  // every path that changes the chat repaints it, including the ones that do
  // not go through a conversation reset.
  if (membersView && membersView.target.peer !== (peer?.key || '')) closeMembers();
  const saved = !isDeletedPeer(peer) && peer.key === savedMessagesKey();
  const title = saved ? t('Saved Messages') : peerTitle(peer, t('Unnamed'));
  if (scheduledView && !scheduledCurrent(scheduledView)) closeScheduled();
  if (chatHeaderMenuTarget && (chatHeaderMenuTarget.peer !== peer.key || chatHeaderMenuTarget.title !== title)) {
    closeChatHeaderMenu(false);
  }
  const face = peer.key === savedMessagesKey() ? savedChatAvatarHTML('sm') : avatarHTML(peer.key, title, 'sm');
  $('#chat-avatar').outerHTML = face.replace('class="avatar sm"', 'class="avatar" id="chat-avatar"');
  $('#chat-title').textContent = title;
  $('#chat-sub').textContent = saved ? t('Your personal chat') : peerSubtitle(peer);
  hydrateAvatar($('#chat-avatar'), true);
  $('#btn-peer-profile').dataset.peer = peer.key;
}

/* ---------- read-only profile gifts ---------- */

function resetProfileGiftPreview(panel) {
  panel.hidden = true;
  panel.open = false;
  $('.profile-gifts-status', panel).textContent = '';
  const list = $('.profile-gifts-list', panel);
  list.replaceChildren();
  list.hidden = true;
}

function bindProfileGiftPreview(panel, owner) {
  panel.addEventListener('toggle', async () => {
    const target = owner();
    if (panel.hidden || !panel.open || !target?.current() || target.view.giftsRequested) return;
    target.view.giftsRequested = true;
    const current = () => !panel.hidden && target.current();
    const status = $('.profile-gifts-status', panel);
    const list = $('.profile-gifts-list', panel);
    const failed = 'Profile gifts could not be loaded. Reopen this profile to try again.';
    status.textContent = t('Loading profile gifts…');
    try {
      const data = await withTimeout(api('/api/peer-profile/gifts?peer=' + encodeURIComponent(target.peer),
        {cache: 'no-store'}), 8500);
      if (!current()) return;
      if (data?.peer !== target.peer || !Array.isArray(data.gifts) || data.gifts.length > 6 ||
          data.gifts.some(gift => !['gift', 'collectible'].includes(gift?.kind) ||
            typeof gift?.title !== 'string' || [...gift.title].length > 80 ||
            (gift.kind === 'collectible' && !gift.title.trim()))) throw new Error(failed);
      if (!data.gifts.length) {
        status.textContent = t('No gifts are shown on this profile.');
        return;
      }
      const items = data.gifts.map(gift => {
        const card = document.createElement('li');
        card.className = 'profile-gift-tile';
        card.dataset.kind = gift.kind;
        const kind = document.createElement('span');
        kind.textContent = t(gift.kind === 'collectible' ? 'Collectible gift' : 'Telegram gift');
        card.append(kind);
        if (gift.title) {
          const name = document.createElement('strong');
          name.dir = 'auto';
          name.textContent = gift.title;
          card.append(name);
        }
        return card;
      });
      list.replaceChildren(...items);
      list.hidden = false;
      status.textContent = '';
    } catch {
      if (current()) status.textContent = t(failed);
    }
  });
}

/* ---------- chat profile ---------- */

let peerProfileView = null;
const peerProfileTypes = {
  self: 'Your account', user: 'Telegram user', bot: 'Telegram bot', group: 'Basic group',
  supergroup: 'Supergroup', channel: 'Telegram channel', deleted: 'Deleted account',
};

function peerProfileCurrent(view) {
  return peerProfileView === view && !accountView.changing && signedInAccount() === view.account &&
    chatMenuScope() === view.scope && state.chatLoad === view.load && state.active === view.peer;
}

function cachedPeerProfile(peer) {
  const kind = peer.deleted === true ? 'deleted' : peer.self || peer.key === savedMessagesKey() ? 'self'
    : peer.bot ? 'bot' : peer.kind === 'chat' ? 'group' : peer.kind === 'channel'
      ? (peer.group ? 'supergroup' : 'channel') : 'user';
  if (kind === 'deleted') return {kind};
  return {
    kind, name: peer.title, username: peer.username, verified: peer.verified === true,
    contact: kind === 'user' && peer.contact === true, avatar: Boolean(peer.photo_id),
  };
}

function paintPeerProfile(profile, view, status = '') {
  const kind = Object.hasOwn(peerProfileTypes, profile.kind) ? profile.kind : 'user';
  const deleted = kind === 'deleted';
  const suppliedName = typeof profile.name === 'string' ? profile.name.trim() : '';
  const userKey = /^user:([1-9][0-9]*)$/.exec(view.peer);
  // Both the immediate preview and an offline reply can come from the
  // dialog cache. Never draw its generated "User <id>" as a profile name.
  const placeholder = profile.live !== true && userKey && suppliedName === 'User ' + userKey[1];
  const name = deleted ? t(peerProfileTypes.deleted) : suppliedName && !placeholder ? suppliedName : t('Unnamed');
  $('#peer-profile-name').textContent = name;
  const relationship = kind === 'user' && profile.contact === true
    ? (profile.mutual === true ? 'Mutual contact' : 'Telegram contact') : peerProfileTypes[kind];
  $('#peer-profile-kind').textContent = (deleted ? '' : t(relationship)) +
    (!deleted && profile.verified === true ? ' · ' + t('Verified') : '');
  $('#peer-profile-kind').hidden = deleted;
  const photo = $('#peer-profile-photo');
  photo.setAttribute('style', avatarStyle(view.peer));
  photo.replaceChildren(initials(name));
  // Reuse the exact chat's already displayed photo. Don't fetch or cache a
  // separate image just because the person looked at its profile.
  if (!deleted && profile.avatar === true) {
    const header = $('#chat-avatar');
    const existing = header?.dataset.avatarShown === view.peer && $('img', header);
    if (existing) photo.replaceChildren(existing.cloneNode());
  }
  const rows = $('#peer-profile-rows');
  rows.replaceChildren();
  const add = (label, value, dir = 'auto') => {
    if (typeof value !== 'string' || !value.trim()) return;
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = t(label);
    const dd = document.createElement('dd');
    dd.dir = dir;
    dd.textContent = value;
    row.append(dt, dd);
    rows.append(row);
  };
  if (!deleted) {
    if (typeof profile.username === 'string' && /^[a-z0-9_]{1,64}$/i.test(profile.username)) {
      add('Username', '@' + profile.username, 'ltr');
    }
    if (profile.live === true) {
      add(kind === 'user' || kind === 'self' ? 'Biography' : 'Description', profile.about);
      if (kind === 'user' && profile.contact === true && typeof profile.phone === 'string' && /^\+[0-9]{5,15}$/.test(profile.phone)) {
        add('Phone number', profile.phone, 'ltr');
      }
      const fmt = new Intl.NumberFormat(dateLocale());
      if (['group', 'supergroup', 'channel'].includes(kind) &&
          Number.isSafeInteger(profile.member_count) && profile.member_count >= 0) {
        add(kind === 'channel' ? 'Subscribers' : 'Members', fmt.format(profile.member_count));
      }
      if (kind === 'supergroup' && Number.isSafeInteger(profile.online_count) && profile.online_count >= 0) {
        add('Online now', fmt.format(profile.online_count));
      }
    }
    // The numeric ID is shown only when the local setting is on. It comes from
    // the profile projection (a decimal string, exact for 64-bit ids); for a
    // cached preview the peer key carries the same id, so the row still works
    // offline. It is the id, never the access hash.
    if (document.documentElement.hasAttribute('data-show-peer-id')) {
      let id = typeof profile.peer_id === 'string' && /^[0-9]{1,20}$/.test(profile.peer_id) ? profile.peer_id : '';
      if (!id) {
        const fromKey = /^[a-z]+:([0-9]{1,20})$/.exec(view.peer);
        if (fromKey) id = fromKey[1];
      }
      if (id) add('Peer ID', id, 'ltr');
    }
  }
  rows.hidden = !rows.childElementCount;
  $('#peer-profile-status').textContent = status ? t(status) : '';
  paintPeerProfileActions(profile, view, kind, deleted);
  const gifts = $('#peer-profile-gifts');
  const eligible = profile.live === true && (
    (kind === 'user' && view.peer.startsWith('user:')) ||
    (kind === 'self' && view.peer === 'user:' + view.account) ||
    (kind === 'channel' && view.peer.startsWith('channel:')));
  if (eligible) gifts.hidden = false;
  else resetProfileGiftPreview(gifts);
}

// Relationship actions in the profile dialog. Only a live profile of another
// user can be blocked, reported or added to contacts, and only a live channel
// or group can be reported. Nothing here is optimistic: the buttons stay
// disabled while the call runs, and the dialog repaints from Telegram's own
// answer or says the change could not be confirmed.
function paintPeerProfileActions(profile, view, kind, deleted) {
  const box = $('#peer-profile-actions');
  const blocked = $('#peer-profile-blocked');
  const block = $('#peer-profile-block');
  const contact = $('#peer-profile-contact');
  const report = $('#peer-profile-report');
  const live = profile.live === true && !deleted;
  const isUser = kind === 'user' && view.peer.startsWith('user:') && view.peer !== 'user:' + view.account;
  const canReport = live && (isUser || kind === 'channel' || kind === 'supergroup' || kind === 'group');
  const blockedNow = profile.blocked === true;
  box.hidden = !live || (!isUser && !canReport);
  blocked.hidden = !(isUser && blockedNow);
  block.hidden = !isUser;
  block.textContent = t(blockedNow ? 'Unblock' : 'Block');
  contact.hidden = !isUser || profile.contact === true;
  report.hidden = !canReport;
  // A half-filled form from another profile must not leak into this one.
  if (!isUser) $('#peer-profile-contact-form').hidden = true;
  if (!canReport) $('#peer-profile-report-form').hidden = true;
}

// Run one profile action against the dialog that opened it. The current()
// check binds the completion to the same peer, chat load, account and scope so
// a delayed answer cannot repaint a dialog that moved on. Block and contact
// answer with Telegram's confirmed profile; a report answers with {ok:true}
// and has no profile state to show, so it only says it was sent.
async function runPeerProfileAction(button, kind, body, doneText) {
  const view = peerProfileView;
  const dialog = $('#peer-profile');
  if (!view || !dialog.open || !peerProfileCurrent(view) || button.disabled) return;
  const paths = { block: '/api/peer-profile/block', contact: '/api/peer-profile/contact', report: '/api/peer-profile/report' };
  const failText = {
    block: 'Could not change the block. Reopen the profile to check.',
    contact: 'Could not add the contact. Reopen the profile to check.',
    report: 'Could not send the report. Try again.',
  }[kind];
  button.disabled = true;
  const status = $('#peer-profile-status');
  try {
    const profile = await withTimeout(api(paths[kind], { method: 'POST', body: JSON.stringify({ peer: view.peer, ...body }) }), 12000, failText);
    if (!peerProfileCurrent(view) || !dialog.open) return;
    if (kind === 'report') {
      if (profile?.ok !== true) throw new Error(failText);
      stopProfileForm('report');
      status.textContent = t(doneText);
      return;
    }
    if (profile?.peer !== view.peer || !Object.hasOwn(peerProfileTypes, profile.kind)) throw new Error(failText);
    paintPeerProfile(profile, view, '');
    if (kind === 'contact') stopProfileForm('contact');
    status.textContent = t(doneText);
  } catch (err) {
    if (peerProfileCurrent(view) && dialog.open) status.textContent = t(err?.message || failText);
  } finally {
    if (peerProfileCurrent(view) && dialog.open) button.disabled = false;
  }
}

function stopProfileForm(kind) {
  const form = $('#peer-profile-' + kind + '-form');
  form.hidden = true;
  form.reset();
}

function closePeerProfile() {
  peerProfileView = null;
  const dialog = $('#peer-profile');
  if (dialog.open) dialog.close();
  $('#peer-profile-name').replaceChildren();
  $('#peer-profile-photo').replaceChildren();
  $('#peer-profile-kind').replaceChildren();
  $('#peer-profile-rows').replaceChildren();
  $('#peer-profile-status').replaceChildren();
  $('#peer-profile-blocked').hidden = true;
  $('#peer-profile-actions').hidden = true;
  stopProfileForm('contact');
  stopProfileForm('report');
  resetProfileGiftPreview($('#peer-profile-gifts'));
}

async function openPeerProfile() {
  const trigger = $('#btn-peer-profile');
  const peer = state.active && peerOf(state.active);
  const account = signedInAccount();
  const dialog = $('#peer-profile');
  if (dialog.open || accountView.changing || !account || !peer || trigger.dataset.peer !== state.active ||
      $('#chat-pane').hidden) return;
  const view = { peer: state.active, load: state.chatLoad, account, scope: chatMenuScope() };
  const cached = cachedPeerProfile(peer);
  peerProfileView = view;
  // Requests from a closed profile still own their old view, never these controls.
  for (const id of ['peer-profile-block', 'peer-contact-save', 'peer-report-send']) {
    $('#' + id).disabled = false;
  }
  const savedNotice = 'Showing saved details. Live profile information is unavailable.';
  paintPeerProfile(cached, view, cached.kind === 'deleted' ? '' : 'Loading profile details…');
  dialog.showModal();
  if (cached.kind === 'deleted') return;
  try {
    const profile = await withTimeout(api('/api/peer-profile?peer=' + encodeURIComponent(view.peer), {cache: 'no-store'}), 8500, savedNotice);
    if (!peerProfileCurrent(view) || !dialog.open) return;
    if (profile?.peer !== view.peer || !Object.hasOwn(peerProfileTypes, profile.kind)) {
      paintPeerProfile(cached, view, savedNotice);
      return;
    }
    paintPeerProfile(profile, view, profile.live === true ? '' : savedNotice);
  } catch {
    if (peerProfileCurrent(view) && dialog.open) paintPeerProfile(cached, view, savedNotice);
  }
}

function bindPeerProfile() {
  const dialog = $('#peer-profile');
  $('#btn-peer-profile').addEventListener('click', event => { if (event.isTrusted) void openPeerProfile(); });
  $('#peer-profile-close').addEventListener('click', closePeerProfile);
  dialog.addEventListener('cancel', event => { event.preventDefault(); closePeerProfile(); });
  $('#peer-profile-block').addEventListener('click', () => {
    const view = peerProfileView;
    if (!view || !dialog.open || !peerProfileCurrent(view)) return;
    // The button reads Unblock while the person is blocked and Block otherwise.
    const blocked = $('#peer-profile-block').textContent === t('Unblock');
    const question = blocked ? 'Unblock this person?' : 'Block this person? They will not be able to message you or see your profile.';
    if (!confirm(t(question))) return;
    void runPeerProfileAction($('#peer-profile-block'), 'block', { blocked: !blocked }, blocked ? 'Unblocked' : 'Blocked');
  });
  $('#peer-profile-contact').addEventListener('click', () => {
    const form = $('#peer-profile-contact-form');
    if (form.hidden) {
      form.hidden = false;
      $('#peer-contact-first').focus();
    } else form.hidden = true;
  });
  $('#peer-contact-cancel').addEventListener('click', () => stopProfileForm('contact'));
  $('#peer-profile-contact-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const first = $('#peer-contact-first').value.trim();
    const last = $('#peer-contact-last').value.trim();
    if (!first && !last) { $('#peer-profile-status').textContent = t('Enter a name for the contact.'); $('#peer-contact-first').focus(); return; }
    void runPeerProfileAction($('#peer-contact-save'), 'contact', { first, last }, 'Contact added.');
  });
  $('#peer-profile-report').addEventListener('click', () => {
    const form = $('#peer-profile-report-form');
    form.hidden = !form.hidden;
    if (!form.hidden) $('#peer-report-reason').focus();
  });
  $('#peer-report-cancel').addEventListener('click', () => stopProfileForm('report'));
  $('#peer-profile-report-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const reason = $('#peer-report-reason').value;
    const comment = $('#peer-report-comment').value.trim();
    void runPeerProfileAction($('#peer-report-send'), 'report', { reason, comment }, 'Report sent.');
  });
  const gifts = $('#peer-profile-gifts');
  bindProfileGiftPreview(gifts, () => {
    const view = peerProfileView;
    return view && {view, peer:view.peer, current:() => dialog.open && peerProfileCurrent(view)};
  });
  // Keep keyboard users in the dialog even at either WebView tab boundary.
  dialog.addEventListener('keydown', event => {
    event.stopPropagation(); // Don't apply chat-wide shortcuts inside a modal.
    if (event.key !== 'Tab') return;
    // A native focus wrap inside the dialog: the last focusable control goes
    // forward to the first, Shift+Tab the other way. With forms open, the
    // action buttons are the last controls, and fields between them stay
    // reachable.
    const focusables = [...dialog.querySelectorAll('button, input, select, textarea, summary, [tabindex="0"]')]
      .filter((el) => !el.disabled && !el.hidden && el.getClientRects().length && !el.closest('[hidden]'));
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus({preventScroll: true});
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus({preventScroll: true});
    }
  });
  dialog.addEventListener('close', () => { if (!dialog.open) closePeerProfile(); });
}

// The core prepares the whole Telegram file before this window receives a
// loopback URL. A slow preparation must never start playing out of the blue.
const VIDEO_FAST_START_MS = 1500;
const VIDEO_OPEN_TIMEOUT_MS = 30000;
const videoRequests = new Map();
let videoIntent = null;

function videoSurface(intent) {
  if (state.active !== intent.peer || state.chatLoad !== intent.load ||
      chatMenuScope() !== intent.scope || accountView.changing) return null;
  return $('#messages').querySelector(`.msg[data-id="${CSS.escape(intent.id)}"] .video-surface`);
}

function paintVideoWait(intent, ui = videoSurface(intent)) {
  if (!ui) return;
  const btn = $('.play.video', ui);
  const cancel = $('.video-wait-cancel', ui);
  const status = $('.video-status', ui);
  if (status.textContent !== intent.status) status.textContent = intent.status;
  const waiting = intent.phase === 'prepare' || intent.phase === 'decode';
  cancel.hidden = !waiting;
  if (waiting) btn?.setAttribute('aria-disabled', 'true');
  else btn?.removeAttribute('aria-disabled');
}

function stopVideoWait(intent, status = '') {
  if (videoIntent !== intent) return;
  videoIntent = null;
  clearTimeout(intent.slowTimer);
  clearTimeout(intent.decoderTimer);
  const decoder = intent.decoder;
  intent.decoder = null;
  if (decoder) {
    decoder.pause();
    decoder.removeAttribute('src');
    decoder.load();
    decoder.remove();
  }
  const ui = videoSurface(intent);
  const cancel = ui && $('.video-wait-cancel', ui);
  const restoreFocus = cancel === document.activeElement;
  paintVideoWait({ ...intent, phase: 'idle', status }, ui);
  if (restoreFocus) $('.play.video', ui)?.focus({ preventScroll: true });
}

function playbackURL(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && !url.username && !url.password) return url.href;
  } catch (_) { /* Non-URLs and invalid replies should use the same retry UI. */ }
  return '';
}

/* A round video message is watched inside the conversation, so it carries its
   own strip instead of the browser's control bar: the strip is the transport,
   a click on the picture plays and pauses, and a drag moves the marker without
   committing anything until the pointer is released. The position is kept per
   message so a replay resumes where it was left; a clip that reached its end
   starts over. */
const roundVideoPositions = new Map();

/* A round video carries sound, so it needs a way to silence it. Telegram puts
   the badge at the top centre of the circle; the same place on this card. The
   press says which way it will go, and the state is kept per message so a
   replay comes back the way it was left. */
const roundVideoMuted = new Map();

const MUTE_ON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 9h3l4-3v12l-4-3H4z" fill="currentColor"/><path d="M16 8l5 8M21 8l-5 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const MUTE_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 9h3l4-3v12l-4-3H4z" fill="currentColor"/><path d="M15 8.5a5 5 0 0 1 0 7M17.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

function attachRoundMute(player, key) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'round-mute';
  const paint = () => {
    const muted = !!player.muted;
    button.innerHTML = muted ? MUTE_ON : MUTE_OFF;
    button.setAttribute('aria-pressed', muted ? 'true' : 'false');
    // The name is the action the press takes, not the state it is in.
    button.setAttribute('aria-label', t(muted ? 'Unmute' : 'Mute'));
    button.title = t(muted ? 'Unmute' : 'Mute');
  };
  player.muted = roundVideoMuted.get(key) === true;
  paint();
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    player.muted = !player.muted;
    if (player.muted) roundVideoMuted.set(key, true);
    else roundVideoMuted.delete(key);
    paint();
  });
  player.addEventListener('volumechange', paint);
  return button;
}

function attachRoundSeek(player, surface, key) {
  const strip = document.createElement('div');
  strip.className = 'round-seek';
  strip.tabIndex = 0;
  strip.setAttribute('role', 'slider');
  strip.setAttribute('aria-label', t('Seek in the video'));
  strip.setAttribute('aria-valuemin', '0');
  strip.setAttribute('aria-valuemax', '0');
  strip.setAttribute('aria-valuenow', '0');
  strip.innerHTML = '<i class="round-seek-fill"></i><i class="round-seek-thumb"></i><span class="round-seek-time" aria-hidden="true"></span>';
  const fill = $('.round-seek-fill', strip);
  const thumb = $('.round-seek-thumb', strip);
  const readout = $('.round-seek-time', strip);
  const clock = (value) => mediaDuration(Math.round(value)) || '0:00';
  let dragging = false;
  let preview = 0;
  const total = () => (Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0);
  const paint = (value) => {
    const length = total();
    const fraction = length > 0 ? Math.min(1, Math.max(0, value / length)) : 0;
    fill.style.inlineSize = (fraction * 100) + '%';
    thumb.style.insetInlineStart = (fraction * 100) + '%';
    strip.setAttribute('aria-valuemax', String(Math.round(length)));
    strip.setAttribute('aria-valuenow', String(Math.round(value)));
    strip.setAttribute('aria-valuetext', `${clock(value)} / ${clock(length)}`);
    readout.textContent = `${clock(value)} / ${clock(length)}`;
  };
  const remember = () => {
    const at = player.currentTime || 0;
    if (player.ended || !(at > 0.4) || at > total() - 0.4) roundVideoPositions.delete(key);
    else roundVideoPositions.set(key, at);
  };
  const commit = (value) => {
    const length = total();
    if (!(length > 0)) return;
    player.currentTime = Math.min(length, Math.max(0, value));
    remember();
  };
  const rtl = () => getComputedStyle(strip).direction === 'rtl';
  const at = (event) => {
    const rect = strip.getBoundingClientRect();
    if (!rect.width) return 0;
    const raw = (event.clientX - rect.left) / rect.width;
    return Math.min(1, Math.max(0, rtl() ? 1 - raw : raw)) * total();
  };
  strip.addEventListener('pointerdown', (event) => {
    if (!(total() > 0)) return;
    dragging = true;
    preview = player.currentTime || 0;
    strip.classList.add('is-dragging');
    try { strip.setPointerCapture(event.pointerId); } catch (_) { /* capture is a convenience */ }
    preview = at(event);
    paint(preview);
    event.preventDefault();
    event.stopPropagation();
  });
  strip.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    preview = at(event);
    paint(preview);
    event.stopPropagation();
  });
  const finish = (apply) => {
    if (!dragging) return;
    dragging = false;
    strip.classList.remove('is-dragging');
    if (apply) commit(preview);
    paint(player.currentTime || 0);
  };
  strip.addEventListener('pointerup', (event) => { event.stopPropagation(); finish(true); });
  // A cancelled pointer, or one the window took away, leaves the marker where
  // the clip actually is rather than at a position nothing committed.
  strip.addEventListener('pointercancel', () => finish(false));
  strip.addEventListener('lostpointercapture', () => finish(false));
  strip.addEventListener('keydown', (event) => {
    const length = total();
    if (!(length > 0)) return;
    let value = player.currentTime || 0;
    const forward = rtl() ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl() ? 'ArrowRight' : 'ArrowLeft';
    if (event.key === forward) value += 5;
    else if (event.key === back) value -= 5;
    else if (event.key === 'Home') value = 0;
    else if (event.key === 'End') value = length;
    else return;
    event.preventDefault();
    commit(value);
    paint(player.currentTime || value);
  });
  player.addEventListener('click', () => {
    if (player.paused) player.play().catch(() => { /* the strip still seeks */ });
    else player.pause();
  });
  player.addEventListener('loadedmetadata', () => {
    const stored = roundVideoPositions.get(key);
    if (stored && stored < total() - 0.4) player.currentTime = stored;
    paint(player.currentTime || 0);
  });
  for (const name of ['timeupdate', 'seeked', 'durationchange', 'play', 'playing']) {
    player.addEventListener(name, () => { if (!dragging) paint(player.currentTime || 0); });
  }
  player.addEventListener('pause', remember);
  player.addEventListener('ended', () => { roundVideoPositions.delete(key); paint(0); });
  // The strip rides on the picture, so it needs a box the picture fills. Left
  // in the surface it would sit below the picture, over the status row.
  const frame = document.createElement('div');
  frame.className = 'round-frame';
  player.after(frame);
  frame.append(player, attachRoundMute(player, key), strip);
  paint(player.currentTime || 0);
  return strip;
}

/* ---- The video player -----------------------------------------------------
   A video opens over the conversation in a dialog, the way a photo opens in
   the viewer: it is something you watch, not something you inspect in a chat
   row. The card underneath keeps its poster and its Download action, and the
   player adds what a streaming site has.

   Two rules shape everything below. The player is on screen from the click,
   with the poster the card was already showing, so the person never reads a
   status line where the picture belongs. And the chat is never touched while
   it plays: the position, the buffered range and the size all come from the
   video element and live in the dialog, not in the message row. */

const PLAYER_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const PLAYER_HIDE_MS = 2600;

const playerView = {
  opener: null, intent: null, hideTimer: 0, lastVolume: 1, dragging: false, painted: '',
};

const PLAYER_ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>',
  sound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h3l4-3v12l-4-3H4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  muted: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h3l4-3v12l-4-3H4z" fill="currentColor"/><path d="M16 8l5 8M21 8l-5 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  expand: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 15v5h-5M20 9V4h-5M4 15v5h5"/></svg>',
  shrink: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M15 20v-5h5M15 4v5h5M9 20v-5H4"/></svg>',
};

function playerNode(id) { return document.getElementById(id); }

/* Time runs left to right in both languages, so the step controls mean the same
   thing in both: Back is earlier in the clip and Forward is later, whatever the
   row's order or the arrow art does. A mirrored row moves the buttons, never the
   arithmetic - a control labelled "Back 10 seconds" that adds ten is a lie in
   Arabic only, which is the worst kind. */

function playerTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/* The buffered range the transport draws. A seekable stream reports several
   ranges; the one under the playhead is the one worth showing. */
function playerBufferedEnd(video, at) {
  try {
    const ranges = video.buffered;
    for (let i = 0; i < ranges.length; i++) {
      if (at >= ranges.start(i) - 0.25 && at <= ranges.end(i) + 0.25) return ranges.end(i);
    }
    if (ranges.length) return ranges.end(ranges.length - 1);
  } catch (_) { /* No ranges yet is not an error. */ }
  return 0;
}

/* The row the player was opened from is the source of truth: when it is rebuilt
   because that message changed - its media replaced or removed - the window
   closes instead of playing a picture the conversation no longer has. An
   unrelated edit patches its own row and leaves this one connected. A paused
   clip fires no media event to bring the next paint, so replacing the row calls
   this itself rather than waiting for one that may never come. */
function playerOpenerCheck() {
  const dialog = playerNode('player');
  if (!dialog || !dialog.open || !playerView.opener || playerView.opener.isConnected) return false;
  closeVideoPlayer();
  return true;
}

/* One place that draws the transport, so the seek bar, the clock and the
   buffered range can never disagree with the element they describe. */
function paintPlayer() {
  const dialog = playerNode('player');
  const video = playerNode('player-video');
  if (!dialog || !video || !dialog.open) return;
  // The row the player was opened from is the source of truth: when it is
  // rebuilt because that message changed - its media replaced or removed - the
  // window closes instead of playing a picture the conversation no longer has.
  // An unrelated edit patches its own row and leaves this one connected.
  if (playerOpenerCheck()) return;
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const at = video.currentTime || 0;
  const seek = playerNode('player-seek');
  if (!playerView.dragging) {
    seek.max = String(duration || 0);
    seek.value = String(Math.min(at, duration || 0));
    seek.style.setProperty('--played', `${duration ? (at / duration) * 100 : 0}%`);
    seek.style.setProperty('--buffered', `${duration ? (playerBufferedEnd(video, at) / duration) * 100 : 0}%`);
  }
  playerNode('player-time').textContent = `${playerTime(at)} / ${playerTime(duration)}`;
  const paused = video.paused;
  const toggle = playerNode('player-toggle');
  if (playerView.painted !== (paused ? 'paused' : 'playing')) {
    playerView.painted = paused ? 'paused' : 'playing';
    toggle.innerHTML = paused ? PLAYER_ICONS.play : PLAYER_ICONS.pause;
    toggle.setAttribute('aria-label', t(paused ? 'Play' : 'Pause'));
    playerNode('player-big').hidden = !paused;
    dialog.dataset.state = paused ? 'paused' : 'playing';
  }
  const muted = video.muted || !video.volume;
  const mute = playerNode('player-mute');
  mute.innerHTML = muted ? PLAYER_ICONS.muted : PLAYER_ICONS.sound;
  mute.setAttribute('aria-label', t(muted ? 'Unmute' : 'Mute'));
  playerNode('player-volume').value = String(muted ? 0 : video.volume);
}

function playerShowChrome(show = true) {
  const bar = playerNode('player-bar');
  const dialog = playerNode('player');
  if (!bar || !dialog) return;
  clearTimeout(playerView.hideTimer);
  bar.classList.toggle('is-hidden', !show);
  dialog.classList.toggle('is-idle', !show);
  if (show && !playerNode('player-video').paused) {
    playerView.hideTimer = setTimeout(() => playerShowChrome(false), PLAYER_HIDE_MS);
  }
}

function playerSetVolume(value) {
  const video = playerNode('player-video');
  const next = Math.max(0, Math.min(1, value));
  video.volume = next;
  video.muted = next === 0;
  if (next > 0) playerView.lastVolume = next;
  paintPlayer();
}

function playerToggle() {
  const video = playerNode('player-video');
  if (video.paused) video.play().catch(() => { /* The transport stays usable. */ });
  else video.pause();
}

function playerStep(seconds) {
  const video = playerNode('player-video');
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  if (!duration) return;
  video.currentTime = Math.max(0, Math.min(duration, (video.currentTime || 0) + seconds));
  paintPlayer();
  playerShowChrome(true);
}

/* The stage asks for the screen, not the dialog: a dialog element refuses
   requestFullscreen outright ("Dialog elements are invalid"), which is how this
   button once did nothing at all. */
function playerFullscreen() {
  const stage = playerNode('player-stage');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (stage && stage.requestFullscreen) stage.requestFullscreen().catch(() => {});
}

function playerFail(text) {
  const dialog = playerNode('player');
  if (!dialog || !dialog.open) return;
  const video = playerNode('player-video');
  video.pause();
  playerNode('player-error-text').textContent = text;
  playerNode('player-error').hidden = false;
  // A transport over a video that cannot play is a row of buttons that do
  // nothing; the sentence, the retry and the close are the whole surface.
  dialog.classList.add('is-failed');
  playerShowChrome(false);
}

function closeVideoPlayer() {
  const dialog = playerNode('player');
  if (!dialog || !dialog.open) return;
  const video = playerNode('player-video');
  const opener = playerView.opener;
  clearTimeout(playerView.hideTimer);
  playerView.intent = null;
  playerView.opener = null;
  playerView.painted = '';
  video.pause();
  video.removeAttribute('src');
  video.load();
  playerNode('player-poster').removeAttribute('src');
  playerNode('player-poster').hidden = true;
  playerNode('player-backdrop').style.removeProperty('background-image');
  playerNode('player-backdrop').classList.remove('is-on');
  playerNode('player-error').hidden = true;
  playerNode('player-stage').removeAttribute('style');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  dialog.close();
  dialog.hidden = true;
  if (opener && opener.isConnected) opener.focus({ preventScroll: true });
}

/* Opening is synchronous on purpose: the dialog and the poster are on screen
   before the core is asked for anything, so the click never lands on an empty
   box and no status line is ever shown where the picture belongs. */
function openVideoPlayer(btn) {
  const { peer, id } = btn.dataset;
  const dialog = playerNode('player');
  if (!dialog || dialog.open) return;
  const scope = chatMenuScope();
  if (state.active !== peer || state.selectMode || accountView.changing) return;
  const video = playerNode('player-video');
  const stage = playerNode('player-stage');
  const poster = playerNode('player-poster');
  const surface = btn.closest('.video-surface') || btn;
  const thumb = $('.poster img', surface);
  const key = JSON.stringify([scope, peer, id]);
  const intent = { peer, id, scope, key, load: state.chatLoad, started: performance.now() };
  playerView.opener = btn;
  playerView.intent = intent;
  playerView.painted = '';
  playerView.dragging = false;
  const backdrop = playerNode('player-backdrop');
  if (thumb && thumb.complete && thumb.naturalWidth) {
    const source = thumb.currentSrc || thumb.src;
    poster.src = source;
    poster.hidden = false;
    backdrop.style.backgroundImage = `url("${source}")`;
    backdrop.classList.add('is-on');
  } else {
    poster.removeAttribute('src');
    poster.hidden = true;
    backdrop.style.removeProperty('background-image');
    backdrop.classList.remove('is-on');
  }
  // The picture is contained inside the stage box and the poster fills that
  // same box, so the window cannot change shape between the click and the
  // first frame: there is one frame and both of them are drawn in it.
  playerNode('player-error').hidden = true;
  dialog.classList.remove('is-failed');
  const download = playerNode('player-download');
  download.dataset.peer = peer;
  download.dataset.msgId = id;
  download.dataset.format = btn.dataset.format || '';
  download.hidden = !(useBridge() && videoSaveEligible(state.messages.find((m) => m.peer_key === peer && m.msg_id === Number(id))));
  playerNode('player-speed').value = String(video.playbackRate || 1);
  dialog.dataset.state = 'paused';
  dialog.hidden = false;
  dialog.showModal();
  stage.focus({ preventScroll: true });
  playerShowChrome(true);
  paintPlayer();
  // The same predicate the card's own wait used: the conversation is still the
  // one this player was opened from, by the same rules the rest of the page
  // uses, so a player left open across a chat change cannot start a video.
  const sameChat = () => state.active === peer && state.chatLoad === intent.load &&
    chatMenuScope() === scope && !accountView.changing;
  const live = () => playerView.intent === intent && dialog.open;
  let job = videoRequests.get(key);
  if (!job) {
    job = api(`/api/play?peer=${encodeURIComponent(peer)}&id=${encodeURIComponent(id)}`)
      .finally(() => videoRequests.delete(key));
    videoRequests.set(key, job);
  }
  job.then((result) => {
    if (!live()) return;
    if (!sameChat()) return closeVideoPlayer();
    const src = playbackURL(result?.url);
    if (!src) return playerFail(t('Video could not be played. Try again.'));
    video.src = src;
    // The click is the intent to watch, so playback starts on its own when the
    // window still has focus. A blocked autoplay leaves the poster and the
    // transport exactly as they are, with nothing said about it.
    if (document.hasFocus()) video.play().catch(() => {});
  }).catch(() => { if (live()) playerFail(t('Video could not be played. Try again.')); });
}

function bindVideoPlayer() {
  const dialog = playerNode('player');
  if (!dialog || dialog.dataset.bound) return;
  dialog.dataset.bound = '1';
  const video = playerNode('player-video');
  const seek = playerNode('player-seek');
  const speed = playerNode('player-speed');
  for (const rate of PLAYER_SPEEDS) {
    const option = document.createElement('option');
    option.value = String(rate);
    option.textContent = `${rate}x`;
    speed.append(option);
  }
  speed.value = '1';
  playerNode('player-toggle').addEventListener('click', playerToggle);
  playerNode('player-big').addEventListener('click', playerToggle);
  playerNode('player-back').addEventListener('click', () => playerStep(-10));
  playerNode('player-forward').addEventListener('click', () => playerStep(10));
  playerNode('player-mute').addEventListener('click', () => {
    const muted = video.muted || !video.volume;
    playerSetVolume(muted ? (playerView.lastVolume || 1) : 0);
  });
  playerNode('player-volume').addEventListener('input', (event) => playerSetVolume(Number(event.target.value)));
  speed.addEventListener('change', () => {
    const rate = Number(speed.value) || 1;
    video.playbackRate = rate;
    playerShowChrome(true);
  });
  playerNode('player-fullscreen').addEventListener('click', playerFullscreen);
  playerNode('player-close').addEventListener('click', closeVideoPlayer);
  playerNode('player-retry').addEventListener('click', () => {
    const opener = playerView.opener;
    const intent = playerView.intent;
    closeVideoPlayer();
    if (opener && opener.isConnected && intent) openVideoPlayer(opener);
  });
  playerNode('player-download').addEventListener('click', (event) => saveVideo(event.currentTarget));
  seek.addEventListener('input', () => {
    playerView.dragging = true;
    const at = Number(seek.value) || 0;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    seek.style.setProperty('--played', `${duration ? (at / duration) * 100 : 0}%`);
    playerNode('player-time').textContent = `${playerTime(at)} / ${playerTime(video.duration || 0)}`;
  });
  const commitSeek = () => {
    if (!playerView.dragging) return;
    playerView.dragging = false;
    video.currentTime = Number(seek.value) || 0;
    paintPlayer();
    playerShowChrome(true);
  };
  seek.addEventListener('change', commitSeek);
  seek.addEventListener('pointerup', commitSeek);
  video.addEventListener('loadeddata', () => {
    if (!dialog.open) return;
    playerNode('player-poster').hidden = true;
  });
  for (const name of ['timeupdate', 'progress', 'durationchange', 'seeked', 'loadedmetadata']) {
    video.addEventListener(name, () => { if (dialog.open) paintPlayer(); });
  }
  for (const name of ['play', 'pause', 'playing', 'ended', 'waiting']) {
    video.addEventListener(name, () => { if (dialog.open) { paintPlayer(); playerShowChrome(true); } });
  }
  video.addEventListener('error', () => {
    if (!dialog.open || !video.getAttribute('src')) return;
    const code = video.error?.code;
    playerFail(t(code === 3 || code === 4 ? 'This video format cannot be played in Uno.' : 'Video could not be played. Try again.'));
  });
  video.addEventListener('click', playerToggle);
  video.addEventListener('dblclick', playerFullscreen);
  dialog.addEventListener('pointermove', () => playerShowChrome(true));
  dialog.addEventListener('focusin', () => playerShowChrome(true));
  // A click on the backdrop is the dialog itself, not the stage inside it: that
  // is the gesture a person makes to put the player away.
  dialog.addEventListener('click', (event) => { if (event.target === dialog) closeVideoPlayer(); });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeVideoPlayer(); });
  dialog.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target && target.matches && target.matches('select, input[type="range"]') &&
        !['Escape', ' ', 'Spacebar'].includes(event.key)) return;
    // The timeline is not mirrored, so neither are the keys that walk it.
    const forward = 'ArrowRight';
    const back = 'ArrowLeft';
    switch (event.key) {
      case ' ': case 'Spacebar': case 'k': case 'K':
        event.preventDefault(); playerToggle(); break;
      case forward: event.preventDefault(); playerStep(5); break;
      case back: event.preventDefault(); playerStep(-5); break;
      case 'l': case 'L': event.preventDefault(); playerStep(10); break;
      case 'j': case 'J': event.preventDefault(); playerStep(-10); break;
      case 'ArrowUp': event.preventDefault(); playerSetVolume(video.volume + 0.1); playerShowChrome(true); break;
      case 'ArrowDown': event.preventDefault(); playerSetVolume(video.volume - 0.1); playerShowChrome(true); break;
      case 'm': case 'M': event.preventDefault(); playerNode('player-mute').click(); break;
      case 'f': case 'F': event.preventDefault(); playerFullscreen(); break;
      case 'Escape': event.preventDefault(); closeVideoPlayer(); break;
      default: break;
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const full = document.fullscreenElement === playerNode('player-stage');
    const button = playerNode('player-fullscreen');
    button.innerHTML = full ? PLAYER_ICONS.shrink : PLAYER_ICONS.expand;
    button.setAttribute('aria-label', t(full ? 'Exit fullscreen' : 'Fullscreen'));
  });
}

async function playVideo(btn) {
  const { peer, id, kind } = btn.dataset;
  const scope = chatMenuScope();
  if (state.active !== peer || state.selectMode || accountView.changing) return;
  // A video opens in the player; a round video is watched where it sits and
  // keeps the strip below. Two surfaces, because they are two different things:
  // one is a clip you watch, the other is a note in a conversation.
  if (kind !== 'round') { openVideoPlayer(btn); return; }
  const key = JSON.stringify([scope, peer, id]);
  if (videoIntent?.key === key && videoIntent.load === state.chatLoad) return;
  if (videoIntent) stopVideoWait(videoIntent);
  let job = videoRequests.get(key);
  if (!job && videoRequests.size >= 2) {
    $('.video-status', btn.parentElement).textContent = t('Another video is still being prepared. Try again shortly.');
    return;
  }
  if (!job) {
    job = api(`/api/play?peer=${encodeURIComponent(peer)}&id=${encodeURIComponent(id)}`)
      .finally(() => videoRequests.delete(key));
    videoRequests.set(key, job);
  }
  const intent = {
    peer, id, scope, key, load: state.chatLoad, phase: 'prepare', started: performance.now(),
    allowAutoplay: document.hasFocus(), status: t('Preparing video…'),
  };
  videoIntent = intent;
  paintVideoWait(intent);
  intent.slowTimer = setTimeout(() => {
    if (videoIntent !== intent) return;
    intent.status = t('Getting the video from Telegram. Large videos can take a while.');
    paintVideoWait(intent);
  }, VIDEO_FAST_START_MS);
  let source;
  try {
    source = playbackURL((await job)?.url);
    if (!source) throw new Error('no media URL');
  } catch (_) {
    stopVideoWait(intent, t('Video could not be played. Try again.'));
    return;
  }
  if (videoIntent !== intent) return;
  const ui = videoSurface(intent);
  const opener = ui && $('.play.video', ui);
  if (!opener) { stopVideoWait(intent); return; }

  const round = opener.dataset.kind === 'round';
  if (round) stopVideoWait(intent);
  else clearTimeout(intent.slowTimer);
  const player = document.createElement('video');
  player.className = round ? 'player' : 'video-decoder';
  // A round video message has no browser control bar: its strip carries the
  // position, so two timelines would only fight each other.
  player.controls = false;
  player.preload = 'auto';
  player.playsInline = true;
  player.tabIndex = round ? 0 : -1;
  if (!round) player.setAttribute('aria-hidden', 'true');
  player.setAttribute('aria-label', t('Video player'));
  const status = $('.video-status', ui);
  const toggle = document.createElement('button');
  toggle.className = 'video-playback-toggle';
  toggle.type = 'button';
  toggle.hidden = true;
  toggle.textContent = t('Play video');
  let promoted = false;
  const setStatus = (text) => { status.textContent = text; };
  const visible = () => promoted && player.isConnected && videoSurface(intent) === ui;
  const promote = () => {
    if (promoted) return true;
    if (!round && (videoIntent !== intent || intent.decoder !== player ||
        !opener.isConnected || !player.isConnected || videoSurface(intent) !== ui ||
        player.readyState < player.HAVE_CURRENT_DATA || !player.videoWidth || !player.videoHeight)) return false;
    const hadFocus = document.activeElement === opener || document.activeElement === $('.video-wait-cancel', ui);
    // Playback takes ownership only once a frame is available. Cancellation
    // would dismantle the decoder, so detach it from the wait state first.
    intent.decoder = null;
    if (!round) stopVideoWait(intent);
    promoted = true;
    player.className = 'player';
    player.tabIndex = 0;
    player.removeAttribute('aria-hidden');
    player.controls = !round;
    status.before(toggle);
    opener.replaceWith(player);
    if (hadFocus) player.focus({ preventScroll: true });
    if (round) {
      ui.classList.add('is-round');
      attachRoundSeek(player, ui, `${signedInAccount()}|${peer}|${id}`);
    } else {
      toggle.hidden = false;
      setStatus(t('Video ready. Press Play in the player.'));
    }
    return true;
  };
  toggle.addEventListener('click', () => {
    if (!visible()) return;
    if (player.paused) player.play().catch(() => setStatus(t('Video could not be played. Try again.')));
    else { player.pause(); updateToggle(); }
  });
  const updateToggle = () => { toggle.textContent = t(player.paused ? 'Play video' : 'Pause video'); };
  const failed = (text) => {
    clearTimeout(openTimer);
    if (!promoted) { stopVideoWait(intent, text); return; }
    if (!visible()) return;
    const hadFocus = document.activeElement === player || document.activeElement === toggle;
    player.pause();
    player.removeAttribute('src');
    player.load();
    player.replaceWith(opener);
    toggle.remove();
    setStatus(text);
    if (hadFocus) opener.focus({ preventScroll: true });
  };
  const openTimer = setTimeout(() => failed(t('Video could not be played. Try again.')), VIDEO_OPEN_TIMEOUT_MS);
  if (!round) intent.decoderTimer = openTimer;
  player.addEventListener('error', () => {
    const kind = player.error?.code;
    failed(t(kind === 3 || kind === 4 ? 'This video format cannot be played in Uno.' : 'Video could not be played. Try again.'));
  });
  player.addEventListener('play', updateToggle);
  player.addEventListener('pause', updateToggle);
  player.addEventListener('ended', updateToggle);
  player.addEventListener('waiting', () => { if (visible() && !player.paused) setStatus(t('Buffering video…')); });
  player.addEventListener('playing', () => { if (visible()) setStatus(''); });
  player.addEventListener('loadeddata', () => { if (!round) promote(); }, { once: true });
  player.addEventListener('canplay', () => {
    if (!promote() || !visible()) return;
    clearTimeout(openTimer);
    toggle.hidden = false;
    setStatus(t('Video ready. Press Play in the player.'));
    if (intent.allowAutoplay && document.hasFocus() && performance.now() - intent.started < VIDEO_FAST_START_MS) {
      player.play().catch(() => { /* Native controls remain usable when autoplay is blocked. */ });
    }
  }, { once: true });
  if (round) {
    setStatus(t('Opening video player…'));
    promote();
  } else {
    intent.phase = 'decode';
    intent.status = t('Opening video player…');
    intent.decoder = player;
    paintVideoWait(intent, ui);
    opener.after(player);
  }
  player.src = source;
}

// The shortest bar a quiet slice draws, as a percentage of the wave's height,
// and the two states of the one control the player has. A silent slice is still
// a bar: the floor is the drawing's, not a claim about the audio.
const AUDIO_FLOOR = 6;
const AUDIO_ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.5v9l7-4.5-7-4.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5h3.4v13H7zM13.6 5.5H17v13h-3.4z" fill="currentColor"/></svg>',
};

// Voice messages and audio tracks use the same local audio controls, but
// leave the original card and its facts available if preparation fails.
async function playMedia(btn) {
  if (btn.classList.contains('video')) return playVideo(btn);
  const { peer, id, kind } = btn.dataset;
  if (!['voice', 'audio'].includes(kind) || state.active !== peer || state.selectMode ||
      accountView.changing || btn.dataset.busy) return;
  const surface = btn.closest('.audio-surface');
  const status = surface && $('.audio-status', surface);
  if (!status) return;
  const scope = chatMenuScope(), load = state.chatLoad, started = performance.now();
  const current = () => surface.isConnected && state.active === peer && state.chatLoad === load &&
    chatMenuScope() === scope && !accountView.changing;
  const quick = () => document.hasFocus() && performance.now() - started < VIDEO_FAST_START_MS;
  const mayAutoplay = document.hasFocus();
  const failed = () => { if (current()) status.textContent = t('Audio could not be played. Try again.'); };
  btn.dataset.busy = '1';
  btn.setAttribute('aria-disabled', 'true');
  status.textContent = t('Preparing audio…');
  try {
    const result = await api(`/api/play?peer=${encodeURIComponent(peer)}&id=${encodeURIComponent(id)}`);
    if (!current() || !btn.isConnected) return;
    const src = playbackURL(result?.url);
    if (!src) { failed(); return; }
    // Named before the button leaves the row: after the swap the button has no
    // ancestor, so the sender and the time would both come back empty and the
    // name would fall back to the chat for every note in it.
    const label = audioScrubLabel(btn);
    const focused = document.activeElement === btn;
    const ui = audioPlayer(btn, label);
    const player = ui.player;
    const visible = () => current() && ui.row.isConnected;
    player.addEventListener('error', () => {
      if (!visible()) return;
      const wasFocused = ui.ownsFocus();
      ui.destroy();
      ui.row.replaceWith(btn);
      player.removeAttribute('src');
      player.load();
      failed();
      if (wasFocused) btn.focus({ preventScroll: true });
    }, { once: true });
    player.addEventListener('canplay', () => {
      if (!visible()) return;
      if (mayAutoplay && quick()) {
        player.play().catch(() => {
          if (visible()) status.textContent = t('Audio ready. Press Play in the player.');
        });
      } else {
        status.textContent = t('Audio ready. Press Play in the player.');
      }
    }, { once: true });
    player.addEventListener('playing', () => { if (visible()) status.textContent = ''; });
    btn.replaceWith(ui.row);
    if (focused) ui.toggle.focus({ preventScroll: true });
    player.src = src;
  } catch (_) {
    failed();
  } finally {
    delete btn.dataset.busy;
    btn.removeAttribute('aria-disabled');
  }
}

/* One bar per slice the note carries, in the order it carries them. The count
   is the sender's, not the card's: a note with sixty-three slices draws
   sixty-three bars and the row sizes them, so nothing about the sound is
   averaged away to fit a width. */
function audioWaveBars(peaks) {
  let out = '';
  for (const peak of peaks) {
    const height = Math.max(AUDIO_FLOOR, Math.min(100, Math.round(peak)));
    out += `<i style="height:${height}%"></i>`;
  }
  return out;
}

/* One drawing of the wave, used twice: the quiet bars, and a copy above them
   that is clipped to the played part. Two copies rather than a class on each
   bar, because the playhead moves on every animation frame and repainting
   thirty-six bars sixty times a second is a cost the sound does not need.

   No peaks is a real case - an old message, or a client that never set the
   attribute - and it draws no bars at all: the slot stays empty and asks for
   them, and a shape that would pass for a real one is the thing this
   replaces. */
function waveSpan(peaks, played) {
  const bars = Array.isArray(peaks) && peaks.length ? audioWaveBars(peaks) : '';
  return `<span class="wave${bars ? '' : ' is-empty'}${played ? ' wave-played' : ''}"${bars ? '' : ' data-wave="pending"'} aria-hidden="true">${bars}</span>`;
}

/* The player that replaces the card's play control. It is one component: the
   conversation and the sender's own bubble are drawn by the same function, so
   they cannot drift apart, and the only difference between them is the bubble's
   own colours.

   The audio element stays the source of truth for the length and the position.
   This draws it: the playhead is read on an animation frame so it moves with
   the sound instead of stepping four times a second, and a drag paints where
   the pointer is without writing anything until it is released. */
function audioPlayer(btn, label) {
  const voice = btn.dataset.kind === 'voice';
  const seconds = Math.max(0, Number(btn.dataset.seconds) || 0);
  const row = document.createElement('div');
  row.className = 'audio-player';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'audio-toggle';
  const main = document.createElement('div');
  main.className = 'audio-main';
  // An audio track keeps its name and its size while it plays; a voice note has
  // nothing to say beyond its length, which the clock now says twice over.
  const facts = $('.play-text', btn);
  if (!voice && facts) main.appendChild(facts.cloneNode(true));
  const scrub = document.createElement('div');
  scrub.className = 'audio-scrub';
  scrub.tabIndex = 0;
  scrub.setAttribute('role', 'slider');
  scrub.setAttribute('aria-label', label || t('Seek in the audio'));
  scrub.setAttribute('aria-valuemin', '0');
  scrub.setAttribute('aria-valuemax', String(Math.round(seconds)));
  scrub.setAttribute('aria-valuenow', '0');
  // The bars the card is already drawing travel into the player, so the two
  // cannot disagree, and a note whose peaks arrive later fills both at once.
  const card = $('.wave', btn);
  const quiet = card ? card.cloneNode(true) : null;
  const lit = quiet ? quiet.cloneNode(true) : null;
  if (lit) lit.classList.add('wave-played');
  scrub.innerHTML = (quiet ? quiet.outerHTML : waveSpan(null, false)) +
    (lit ? lit.outerHTML : waveSpan(null, true)) + '<i class="audio-scrub-fill"></i>';
  const fill = $('.audio-scrub-fill', scrub);
  const times = document.createElement('span');
  times.className = 'audio-times';
  times.innerHTML = '<span class="audio-elapsed">0:00</span>' +
    `<span class="audio-remaining">-${mediaDuration(Math.round(seconds)) || '0:00'}</span>`;
  const elapsed = $('.audio-elapsed', times), remaining = $('.audio-remaining', times);
  const player = document.createElement('audio');
  player.className = 'player';
  player.preload = 'auto';
  // The page draws the transport, so the engine carries no chrome of its own and
  // stays out of the tab order: the play control and the slider are the two
  // things a keyboard reaches, in that order.
  player.tabIndex = -1;
  player.hidden = true;
  main.append(scrub, times);
  row.append(toggle, main, player);

  const clock = (value) => mediaDuration(Math.round(value)) || '0:00';
  const length = () => (Number.isFinite(player.duration) && player.duration > 0 ? player.duration : seconds);
  let dragging = false;
  let frame = 0;
  let lastSecond = -1;
  let lastTotal = -1;
  const paint = (value) => {
    const total = length();
    const fraction = total > 0 ? Math.min(1, Math.max(0, value / total)) : 0;
    fill.style.width = (fraction * 100) + '%';
    scrub.style.setProperty('--played', (fraction * 100) + '%');
    scrub.setAttribute('aria-valuemax', String(Math.max(0, Math.round(total))));
    scrub.setAttribute('aria-valuenow', String(Math.max(0, Math.round(value))));
    scrub.setAttribute('aria-valuetext', `${clock(value)} / ${clock(total)}`);
    // The two clocks are text, so they are written when the second or the
    // length changes rather than on every frame.
    const second = Math.floor(value);
    const whole = Math.round(total);
    if (second !== lastSecond || whole !== lastTotal) {
      lastSecond = second;
      lastTotal = whole;
      elapsed.textContent = clock(value);
      remaining.textContent = '-' + clock(Math.max(0, total - value));
    }
  };
  const seek = (value) => {
    const total = length();
    if (!(total > 0)) return;
    player.currentTime = Math.min(total, Math.max(0, value));
  };
  const rtl = () => getComputedStyle(scrub).direction === 'rtl';
  const at = (event) => {
    const rect = scrub.getBoundingClientRect();
    if (!rect.width) return 0;
    const raw = (event.clientX - rect.left) / rect.width;
    return Math.min(1, Math.max(0, rtl() ? 1 - raw : raw)) * length();
  };
  const finish = (commit) => {
    if (!dragging) return;
    dragging = false;
    const value = Number(fill.dataset.preview || player.currentTime || 0);
    delete fill.dataset.preview;
    if (commit) seek(value);
    paint(player.currentTime || 0);
  };
  scrub.addEventListener('pointerdown', (event) => {
    if (!(length() > 0)) return;
    dragging = true;
    try { scrub.setPointerCapture(event.pointerId); } catch (_) { /* capture is a convenience */ }
    fill.dataset.preview = String(at(event));
    paint(Number(fill.dataset.preview));
    event.preventDefault();
  });
  scrub.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    fill.dataset.preview = String(at(event));
    paint(Number(fill.dataset.preview));
  });
  scrub.addEventListener('pointerup', () => finish(true));
  // A cancelled pointer, or one the window took away, puts the marker back
  // where the audio actually is instead of leaving a position nothing
  // committed.
  scrub.addEventListener('pointercancel', () => finish(false));
  scrub.addEventListener('lostpointercapture', () => finish(false));
  scrub.addEventListener('keydown', (event) => {
    const total = length();
    if (!(total > 0)) return;
    let value = player.currentTime || 0;
    const forward = rtl() ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl() ? 'ArrowRight' : 'ArrowLeft';
    if (event.key === forward) value += 5;
    else if (event.key === back) value -= 5;
    else if (event.key === 'PageUp') value += 10;
    else if (event.key === 'PageDown') value -= 10;
    else if (event.key === 'Home') value = 0;
    else if (event.key === 'End') value = total;
    else return;
    event.preventDefault();
    seek(value);
    paint(player.currentTime || value);
  });

  // The playhead follows the sound, so it is read from the element rather than
  // from an event that arrives four times a second.
  const tick = () => {
    frame = 0;
    if (!player.isConnected || player.paused) return;
    if (!dragging) paint(player.currentTime || 0);
    frame = requestAnimationFrame(tick);
  };
  const run = () => {
    if (!frame && !player.paused && player.isConnected) frame = requestAnimationFrame(tick);
  };
  const paintToggle = () => {
    const paused = player.paused;
    toggle.innerHTML = `<span class="play-ico">${paused ? AUDIO_ICON.play : AUDIO_ICON.pause}</span>`;
    // The name is the action the press takes, not the state it is in.
    toggle.setAttribute('aria-label', t(paused ? 'Play' : 'Pause'));
    row.dataset.state = paused ? 'paused' : 'playing';
  };
  toggle.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (player.paused) player.play().catch(() => { /* the status line says why */ });
    else player.pause();
  });
  for (const name of ['timeupdate', 'loadedmetadata', 'seeked', 'durationchange']) {
    player.addEventListener(name, () => { if (!dragging) paint(player.currentTime || 0); });
  }
  player.addEventListener('play', () => { paintToggle(); run(); });
  player.addEventListener('playing', () => { paintToggle(); run(); });
  player.addEventListener('pause', () => { paintToggle(); paint(player.currentTime || 0); });
  player.addEventListener('ended', () => {
    player.currentTime = 0;
    paintToggle();
    paint(0);
  });
  paintToggle();
  paint(0);
  return {
    row, toggle, scrub, player,
    ownsFocus: () => document.activeElement === toggle || document.activeElement === scrub,
    destroy: () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      try { player.pause(); } catch (_) { /* already stopped */ }
    },
  };
}

/* What the slider is for, in words a screen reader can use: the note is named
   by whoever sent it and when, because a chat can hold a dozen of them and
   "seek in the audio" alone says nothing about which. */
function audioScrubLabel(btn) {
  const row = btn.closest('.msg');
  const sender = row ? ($('.sender', row)?.textContent || '').trim() : '';
  const chat = sender || ($('#chat-title')?.textContent || '').trim();
  const meta = row ? ($('.meta', row)?.textContent || '').trim() : '';
  const time = (meta.match(/\d{1,2}:\d{2}/) || [''])[0];
  const parts = [t('Seek in the audio')];
  if (chat) parts.push(chat);
  if (time) parts.push(time);
  return parts.join(', ');
}

// What the window says about a mouse, in the same line the playback probe
// already reports. The packaged app is the only place this answer is real: a
// browser reports what its own launch says, and a headless one reports no hover
// because no mouse is attached, not because the page asked for it. Every hover
// affordance in the page depends on it, so it is worth a line in the log.
function windowMediaNote() {
  const ask = (query) => (window.matchMedia && window.matchMedia(query).matches ? 'yes' : 'no');
  return ` (window hover=${ask('(hover: hover)')} hoverNone=${ask('(hover: none)')} coarse=${ask('(pointer: coarse)')} fine=${ask('(pointer: fine)')})`;
}

// The build's playback probe: play a two second clip the core serves, seek in
// it, and report what happened. It runs only when the core says it was started
// for a probe, which a shipped app never is.
async function runMediaProbe() {
  const report = (result) => api('/api/probe-result', { method: 'POST', body: JSON.stringify({ result }) }).catch(() => {});
  try {
    const info = await api('/api/play?probe=1');
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = info.url;
    v.style.position = 'fixed';
    v.style.left = '-9999px';
    document.body.appendChild(v);
    await new Promise((resolve, reject) => {
      v.addEventListener('loadedmetadata', resolve, { once: true });
      v.addEventListener('error', () => reject(new Error('load failed ' + (v.error ? v.error.message : 'unknown'))), { once: true });
      setTimeout(() => reject(new Error('metadata did not load')), 15000);
    });
    v.currentTime = 1.2;
    await new Promise((resolve, reject) => {
      v.addEventListener('seeked', resolve, { once: true });
      setTimeout(() => reject(new Error('seek did not finish')), 15000);
    });
    await report('seeked to ' + v.currentTime.toFixed(2) + windowMediaNote());
  } catch (err) {
    await report('failed: ' + (err && err.message ? err.message : String(err)));
  }
}

function tickFor(m) {
  const read = m.msg_id <= state.readOutbox;
  const tick = m.out ? `<span class="tick${read ? ' read' : ''}" title="${esc(t(read ? 'Read' : 'Sent'))}">${read ? '✓✓' : '✓'}</span>` : '';
  const edited = m.edit_ts && m.edit_hide === false ? `<span class="edited" title="${esc(t('Edited'))}">${esc(t('edited'))}</span>` : '';
  return `${tick}${edited}${bubbleCounters(m)}${timeOf(m.ts)}`;
}

// Telegram Desktop compacts large counters: 1200 reads 1.2K, 12000 reads 12K.
function compactCount(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1000) return String(Math.floor(n));
  if (n < 999500) {
    const k = n / 1000;
    return (k >= 100 ? String(Math.round(k)) : String(Math.round(k * 10) / 10)) + 'K';
  }
  const m = n / 1e6;
  return (m >= 100 ? String(Math.round(m)) : String(Math.round(m * 10) / 10)) + 'M';
}

function counterText(n, one, many) {
  return `${compactCount(n)} ${t(n === 1 ? one : many)}`;
}

// A channel post shows the view counter and the number of comments Telegram
// reported for it. Only broadcast channels carry views: a supergroup is stored
// as the channel kind with group=true and has neither counter. A post with no
// reported counter draws nothing rather than a zero.
function bubbleCounters(m) {
  const peer = peerOf(m.peer_key);
  if (!peer || peer.kind !== 'channel' || peer.group) return '';
  const views = Number.isFinite(m.views) && m.views > 0 ? Math.floor(m.views) : 0;
  const replies = Number.isFinite(m.replies) && m.replies > 0 ? Math.floor(m.replies) : 0;
  let html = '';
  if (views) html += `<span class="msg-views">${esc(counterText(views, 'view', 'views'))}</span>`;
  if (replies) html += `<span class="msg-comments">${esc(counterText(replies, 'comment', 'comments'))}</span>`;
  return html;
}

// The peaks of a voice note this device recorded, kept per message so the bubble
// draws the sound that was actually captured rather than a shape derived from the
// message id. Stored locally: Telegram carries the audio, not our envelope, so a
// message sent from another device has no peaks here and keeps the derived shape.
const VOICE_WAVE_LIMIT = 400;
function voiceWaveStore() {
  try {
    const raw = localStorage.getItem(profileKey('uno-voice-waves'));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) { return {}; }
}
function saveVoiceWave(peerKey, msgID, peaks) {
  if (!peerKey || !Number.isSafeInteger(msgID) || !Array.isArray(peaks) || !peaks.length) return;
  const store = voiceWaveStore();
  store[`${peerKey}:${msgID}`] = peaks.map((level) => Math.round(Math.max(0, Math.min(1, level)) * 100));
  const keys = Object.keys(store);
  for (const stale of keys.slice(0, Math.max(0, keys.length - VOICE_WAVE_LIMIT))) delete store[stale];
  try { localStorage.setItem(profileKey('uno-voice-waves'), JSON.stringify(store)); } catch (e) { /* full or blocked */ }
}
// The envelope Telegram carries with a voice note: one byte per slice, each
// 0..31, base64 in media_json. It is the same bytes on both ends, so the shape
// the sender's client measured is the shape the other side draws.
function voiceWaveFromInfo(info) {
  const raw = info && typeof info.waveform === 'string' ? info.waveform : '';
  if (!raw) return null;
  try {
    const binary = atob(raw);
    if (!binary.length) return null;
    const out = [];
    for (let i = 0; i < binary.length; i++) out.push(Math.round((binary.charCodeAt(i) / 31) * 100));
    return out;
  } catch (e) { return null; }
}

// The recording's peaks, in the form Telegram carries them: one byte per slice.
function voiceWaveformField(peaks) {
  if (!Array.isArray(peaks) || !peaks.length) return '';
  const bytes = peaks.map((height) => Math.max(0, Math.min(31, Math.round((height / 100) * 31))));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function voiceWave(peerKey, msgID) {
  if (!peerKey || !Number.isSafeInteger(msgID)) return null;
  const peaks = voiceWaveStore()[`${peerKey}:${msgID}`];
  return Array.isArray(peaks) && peaks.length ? peaks : null;
}

// The wave of a note this device did not record comes from the audio: decode it
// once, take the peaks from the samples, and keep them in the same store the
// recording fills. Nothing is added to the wire and the core's upload path does
// not change, because the audio is already there.
function peaksFromAudioBuffer(buffer, bars) {
  const count = bars || 32;
  const channel = buffer.getChannelData(0);
  const size = Math.max(1, Math.floor(channel.length / count));
  const out = [];
  let loudest = 0;
  for (let i = 0; i < count; i++) {
    const start = i * size;
    const end = Math.min(channel.length, start + size);
    let sum = 0;
    for (let j = start; j < end; j++) sum += channel[j] * channel[j];
    const rms = end > start ? Math.sqrt(sum / (end - start)) : 0;
    out.push(rms);
    if (rms > loudest) loudest = rms;
  }
  // Normalised against the loudest part of the note: a quiet recording still
  // reads as a shape, and silence is silence.
  if (!(loudest > 0)) return out.map(() => 0);
  return out.map((value) => Math.round(Math.min(1, value / loudest) * 100));
}

async function decodeVoicePeaks(peerKey, msgID) {
  const response = await fetch(`/api/media-b64?peer=${encodeURIComponent(peerKey)}&id=${encodeURIComponent(msgID)}`);
  if (!response.ok) throw new Error('the note could not be read');
  const body = await response.json();
  const binary = atob(body.data || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) throw new Error('no decoder');
  const ctx = new Context();
  try {
    const buffer = await ctx.decodeAudioData(bytes.buffer);
    return peaksFromAudioBuffer(buffer);
  } finally {
    try { ctx.close(); } catch (e) { /* already closed */ }
  }
}

// Decoding is off the drawing path: a conversation with twenty voice notes must
// not decode twenty files before it paints. Two at a time, and a queue that drops
// its oldest waiters rather than growing without bound - a note whose peaks never
// arrive keeps the empty slot, which is honest, instead of a shape that is not
// the audio.
const VOICE_WAVE_QUEUE_LIMIT = 24;
const voiceWaveQueue = { waiting: [], running: 0, asked: new Set() };
function paintStoredWave(peerKey, msgID) {
  const row = document.querySelector(`.msg[data-id="${msgID}"]`);
  const peaks = voiceWave(peerKey, msgID);
  if (!row || !peaks) return;
  // Every wave in the row: a note that is playing holds two copies of one
  // drawing - the quiet one, and the played one clipped over it - and the card
  // holds a third until it is pressed.
  for (const el of row.querySelectorAll('.wave')) {
    el.innerHTML = audioWaveBars(peaks);
    el.classList.remove('is-empty');
    el.removeAttribute('data-wave');
  }
}
function pumpVoiceWaves() {
  while (voiceWaveQueue.running < 2 && voiceWaveQueue.waiting.length) {
    const next = voiceWaveQueue.waiting.shift();
    voiceWaveQueue.running++;
    decodeVoicePeaks(next.peerKey, next.msgID)
      .then((peaks) => { saveVoiceWave(next.peerKey, next.msgID, peaks); paintStoredWave(next.peerKey, next.msgID); })
      .catch(() => { /* the slot stays empty rather than showing a shape */ })
      .then(() => { voiceWaveQueue.running--; pumpVoiceWaves(); });
  }
}
function scheduleVoiceWave(peerKey, msgID) {
  if (!peerKey || !Number.isSafeInteger(msgID)) return;
  const key = `${peerKey}:${msgID}`;
  if (voiceWave(peerKey, msgID) || voiceWaveQueue.asked.has(key)) return;
  voiceWaveQueue.asked.add(key);
  voiceWaveQueue.waiting.push({ peerKey, msgID });
  while (voiceWaveQueue.waiting.length > VOICE_WAVE_QUEUE_LIMIT) {
    const dropped = voiceWaveQueue.waiting.shift();
    voiceWaveQueue.asked.delete(`${dropped.peerKey}:${dropped.msgID}`);
  }
  pumpVoiceWaves();
}
// Every voice or audio note in the window that has no peaks yet asks for them.
// Called after the list is drawn, so the drawing path never waits on a decode.
function queueVoiceWaves() {
  for (const row of document.querySelectorAll('.msg[data-id]')) {
    const id = Number(row.dataset.id);
    const peerKey = row.dataset.peer || state.active;
    if (!Number.isSafeInteger(id) || !peerKey) continue;
    const wave = row.querySelector('.wave');
    if (!wave || wave.getAttribute('data-wave') !== 'pending') continue;
    scheduleVoiceWave(peerKey, id);
  }
}


function mediaInfoOf(m) {
  try {
    const info = JSON.parse(m.media_json || '{}');
    return info && typeof info === 'object' && !Array.isArray(info) ? info : {};
  } catch (err) { return {}; }
}

function mediaDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const rounded = Math.max(1, Math.floor(seconds));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor(rounded / 60) % 60;
  const tail = String(rounded % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`;
}

function videoPoster(m, info, icon, length, size) {
  // Only request an advertised still image, never the movie itself.
  const thumbnail = typeof info.thumb_type === 'string' && info.thumb_type !== '';
  const src = thumbnail
    ? `/api/media-b64?peer=${encodeURIComponent(m.peer_key)}&id=${encodeURIComponent(m.msg_id)}&thumb=1`
    : '';
  const facts = [length, size].filter(Boolean).join(' · ');
  return `<span class="poster${thumbnail ? ' inline-preview' : ''}"${thumbnail ? ' data-state="new"' : ''}>
    ${thumbnail ? `<img data-media="${esc(src)}" alt="" hidden />` : ''}
    <span class="play-ico">${icon}</span>
    ${facts ? `<span class="poster-dur" id="video-facts-${m.msg_id}"><bdi dir="ltr">${esc(facts)}</bdi></span>` : ''}
  </span>`;
}

function viewerMediaPath(peer, id, thumb = false, revision = '') {
  const rev = revision ? `&rev=${encodeURIComponent(revision)}` : '';
  return `/api/media-b64?peer=${encodeURIComponent(peer)}&id=${encodeURIComponent(id)}${thumb ? '&thumb=1' : ''}${rev}`;
}

function inlineImage(m, kind) {
  const photo = kind === 'photo';
  const info = mediaInfoOf(m);
  const src = viewerMediaPath(m.peer_key, m.msg_id, photo, photo ? m.photo_revision : '');
  // When metadata is missing or invalid, keep the bounded CSS ratio for
  // the life of this row. A decoded image fits inside it without cropping.
  // The dimensions belong to the picture, not to the kind of picture: a sticker
  // arrives with them too, so it can hold its own shape while it loads instead
  // of being drawn as a card of some other size.
  const w = Number(info.w);
  const h = Number(info.h);
  const knownRatio = Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0;
  const ratio = knownRatio ? ` style="--shot-ratio: ${w} / ${h}"` : '';
  // A photo whose file is gone is still a photo: the same shape, with what the
  // reader needs to know inside it, rather than a card of a different size that
  // replaces the picture the message used to be.
  const missing = info.missing === true;
  const label = t(photo ? 'Photo' : 'Sticker');
  // A photo that is not on this device is in that state from the markup, not
  // after a script has looked at it: a row drawn by any path - a live message, a
  // re-render, a restored cache - says why it is empty, and the retry is offered
  // without waiting for a loader that has nothing to load.
  const classes = photo
    ? `inline-preview shot shaped${knownRatio ? '' : ' unknown-ratio'}`
    : `inline-preview inline-sticker${knownRatio ? ' shaped' : ''}`;
  // Telegram ships a stripped preview inside the photo itself: a JPEG header
  // and tail with the middle missing, which blurs up to the photo's own shape.
  // It is the only thing that can be painted before any request is made, so it
  // is what the placeholder shows instead of a grey block. Most photos carry
  // one; the ones that do not keep the plain placeholder rather than pretending.
  const mini = typeof info.minithumb === 'string' && info.minithumb ? `data:image/jpeg;base64,${info.minithumb}` : '';
  return `<div class="${classes}${missing ? ' missing' : ''}${mini && !missing ? ' has-blur' : ''}" data-state="${missing ? 'missing' : 'new'}"${ratio}>
    <button type="button" class="inline-image-open" data-view-image aria-label="${esc(t(photo ? 'Open photo' : 'Open sticker'))}" aria-haspopup="dialog" hidden>
      <img data-media="${esc(src)}" alt="" hidden />
    </button>
    ${mini && !missing ? `<img class="inline-preview-blur" src="${esc(mini)}" alt="" aria-hidden="true" />` : ''}
    <div class="inline-preview-fallback">
      <span class="inline-preview-glyph" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="M4 15l4.5-4.5L13 15l3-3 4 4"/></svg></span>
      <span class="inline-preview-status" role="status">${esc(missing ? t('This photo is not on this device.') : t('Loading preview…'))}</span>
      <button type="button" data-retry-media${missing ? '' : ' hidden'}>${esc(t('Retry preview'))}</button>
    </div>
    ${photo ? `<span class="meta shot-time">${tickFor(m)}</span>` : ''}
  </div>`;
}

// A gif or a video sticker plays. It is fetched when it is near the viewport,
// not on render, so a chat full of them does not pull every file at once.
function animationHTML(m, label) {
  const src = `/api/media-b64?peer=${encodeURIComponent(m.peer_key)}&id=${encodeURIComponent(m.msg_id)}`;
  // A video sticker is decoration and keeps the behaviour it has always had.
  // A gif is something people watch, so it gets controls; the row is only ever
  // drawn for a gif.
  const controls = m.media_kind === 'gif'
    ? `<div class="inline-anim-controls" hidden>
      <button type="button" data-anim-toggle aria-pressed="false">${esc(t('Pause'))}</button>
      <button type="button" data-anim-speed aria-label="${esc(t('Playback speed'))}">${esc(t('1x'))}</button>
    </div>`
    : '';
  // A gif or a video sticker holds its own shape while it decodes, so the row
  // does not jump when it arrives. Where Telegram reported no dimensions the
  // label stays, because a card is all there is to draw.
  const info = mediaInfoOf(m);
  const w = Number(info.w);
  const h = Number(info.h);
  const shaped = Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0;
  const glyph = `<span class="inline-preview-glyph" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>`;
  return `<div class="inline-preview inline-anim${shaped ? ' shaped' : ''}" data-state="new"${shaped ? ` style="--shot-ratio: ${w} / ${h}"` : ''}>
    <video data-media="${esc(src)}" muted loop playsinline autoplay hidden></video>
    ${controls}
    <div class="inline-preview-fallback">
      ${shaped ? glyph : `<strong>${esc(label)}</strong>`}
      <span class="inline-preview-status" role="status">${esc(t('Loading preview…'))}</span>
      <button type="button" data-retry-media hidden>${esc(t('Retry preview'))}</button>
    </div>
  </div>`;
}

function isVideoSticker(m) {
  return m.media_kind === 'sticker' && /^video\/webm$/i.test(String(mediaInfoOf(m).mime || ''));
}

const videoSaves = new Set();

function videoSaveEligible(m) {
  return m && m.media_kind === 'video' && Number.isSafeInteger(m.msg_id) &&
    m.msg_id > 0 && m.msg_id <= 2147483647 && !m.ttl && !m.deleted;
}

function videoSaveControl(m) {
  if (!useBridge() || !videoSaveEligible(m)) return '';
  const info = mediaInfoOf(m);
  const format = typeof info.name === 'string' && /\.([a-z0-9]{2,4})$/i.exec(info.name)?.[1].toLowerCase();
  const scope = accountView.snapshot?.scope || '';
  const busy = videoSaves.has(`${scope}|${m.peer_key}|${m.msg_id}`);
  return `<button type="button" class="video-download" data-video-save data-peer="${esc(m.peer_key)}"
    data-msg-id="${m.msg_id}" data-format="${esc(format || '')}"${busy ? ' aria-busy="true" aria-disabled="true"' : ''}>
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-4-4 4 4 4-4M5 17v3h14v-3"/></svg>
    <span>${esc(t(busy ? 'Waiting for video save…' : 'Download video'))}</span>
  </button>`;
}

function paintVideoSave(button, busy) {
  if (busy) {
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-disabled', 'true');
  } else {
    button.removeAttribute('aria-busy');
    button.removeAttribute('aria-disabled');
  }
  $('span', button).textContent = t(busy ? 'Waiting for video save…' : 'Download video');
}

async function saveVideo(button) {
  const peer = button.dataset.peer;
  const msgID = Number(button.dataset.msgId);
  const scope = accountView.snapshot?.scope || '';
  const key = `${scope}|${peer}|${msgID}`;
  const message = state.messages.find((m) => m.peer_key === peer && m.msg_id === msgID);
  if (!useBridge() || !scope || accountView.changing || state.selectMode || peer !== state.active ||
      !videoSaveEligible(message) || videoSaves.size) return;
  const load = state.chatLoad;
  videoSaves.add(key);
  paintVideoSave(button, true);
  const sameChat = () => accountView.snapshot?.scope === scope && !accountView.changing && state.active === peer;
  const current = () => sameChat() && load === state.chatLoad && state.status?.state === 'ready';
  try {
    const result = await api('/api/video/save', {
      method: 'POST', body: JSON.stringify({peer, msg_id:msgID, format:button.dataset.format}),
    });
    if (current() && result?.ok) toast(t('Video saved.'));
    else if (current() && !result?.cancelled) toast(t('Uno could not confirm that the video was saved.'), true);
  } catch (err) {
    if (current()) toast(t(err.message || 'The video could not be saved.'), true);
  } finally {
    videoSaves.delete(key);
    if (sameChat()) {
      const live = $('#messages').querySelector(`.msg[data-id="${msgID}"] [data-video-save]`);
      if (live?.dataset.peer === peer) paintVideoSave(live, false);
    }
  }
}

function bubbleTime(m) {
  return `<span class="meta">${tickFor(m)}</span>`;
}

// earlierVersions is every version before the one on screen, oldest first. The
// list is the core's; a row written before it existed has one previous version
// and reads as a list of one, so an upgraded cache shows what it always showed
// until the next edit adds to it.
function earlierVersions(m) {
  // The server hid the edit: it withheld the fact that this message changed, so
  // showing the older wording would give away exactly what it withheld. This is
  // checked here rather than at each of the two places that draw a version, so
  // the list and the single line cannot drift apart.
  if (m.edit_hide === true) return [];
  let versions = [];
  if (typeof m.edit_history === 'string' && m.edit_history) {
    try { versions = JSON.parse(m.edit_history); } catch (err) { versions = []; }
  }
  if (!Array.isArray(versions) || !versions.length) {
    if (m.prev_text && m.prev_text !== m.text) versions = [{ text: m.prev_text, ts: m.prev_ts || 0 }];
  }
  // A version is kept when it says something, not when it differs from the text
  // on screen: an edit can come back to a wording it used before, and filtering
  // the list by the current text hid the original wording of a message that
  // returned to it. The single-line path above still guards the legacy case,
  // where prev_text is the message's own text on a row that never changed.
  return versions.filter((v) => v && typeof v.text === 'string' && v.text);
}

// A media Telegram did send and Uno cannot draw is a different fact from one
// Telegram withheld. Saying the first is the second tells a person something
// untrue about their own message.
// Telegram's dice games, keyed by the emoji that arrives with each roll.
// Telegram sends MessageMediaDice.Emoticon as the emoji character itself, not a
// name, so the table is keyed by what actually arrives. Keyed by a name, every
// real message missed and fell through to the die: the number was right and the
// game was wrong, which is the part a person notices.
const DICE_GAMES = {
  '🎲': { label: 'Dice roll', faces: () => '🎲' },
  '🎯': { label: 'Dart throw', faces: () => '🎯' },
  '🏀': { label: 'Basketball shot', faces: () => '🏀' },
  '⚽': { label: 'Football kick', faces: () => '⚽' },
  '🎳': { label: 'Bowling throw', faces: () => '🎳' },
  // A slot machine's value is opaque: Telegram packs three 2-bit slot numbers
  // into it and uses each to index a frame of the animated stickerset that
  // draws the reels (core.telegram.org/api/dice#slot-machine). Uno has no such
  // stickerset, so the card draws the slot icon and the number as returned.
  '🎰': { label: 'Slot machine', faces: () => '🎰' },
};

// A dice message with no emoticon at all falls back to the die, which is what
// every client shows for a game it cannot name.
function diceGame(emoticon) {
  return DICE_GAMES[emoticon] || DICE_GAMES['🎲'];
}

function dicePresentation(m) {
  const info = mediaInfoOf(m);
  const game = diceGame(info.emoticon);
  const value = Number.isInteger(info.value) && info.value > 0 ? info.value : 0;
  const rolling = value === 0 && (info.pending === true || info.value === 0);
  return { game, value, rolling, result: value ? String(value) : t(rolling ? 'Rolling…' : 'Result unavailable') };
}

// The core names a known unsupported constructor (story, giveaway, invoice,
// game…) in media_json's name, so a card and a chat-list row can say what
// arrived instead of a generic "unsupported attachment".
const UNSUPPORTED_MEDIA_NAMES = { story: 'Story', giveaway: 'Giveaway', giveawayresults: 'Giveaway results',
  invoice: 'Invoice', game: 'Game', paidmedia: 'Paid media', todo: 'To-do list', widget: 'Widget',
  videostream: 'Video stream' };

function unsupportedMediaLabel(kind, info) {
  const short = { gif: 'GIF', geo: 'Location', contact: 'Contact', poll: 'Poll' };
  if (kind && short[kind]) return t(short[kind]);
  if (kind && UNSUPPORTED_MEDIA_NAMES[kind]) return t(UNSUPPORTED_MEDIA_NAMES[kind]);
  if (info && typeof info.name === 'string' && Object.hasOwn(UNSUPPORTED_MEDIA_NAMES, info.name)) {
    return t(UNSUPPORTED_MEDIA_NAMES[info.name]);
  }
  return '';
}

function unsupportedMediaHTML(kind, info = null) {
  const label = unsupportedMediaLabel(kind, info);
  const name = label ? `${label}: ` : '';
  return `<div class="missing-media"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"/><path d="M4 15l4.5-4.5L13 15l3-3 4 4"/></svg><span class="missing-label">${esc(name)}${esc(t('Uno cannot show this kind of message yet.'))}</span></div>`;
}

// A media Telegram named but did not send still says what it was, so a blank
// line never has to be the diagnosis.
function missingMediaLabel(kind) {
  if (kind === 'photo') return t('Telegram sent this message without its photo.');
  if (kind === 'file') return t('Telegram sent this message without its file.');
  return t('Telegram sent this message without its content.');
}

// A service message Telegram sends as a gift, a giveaway or a prize: Uno cannot
// draw the gift, but the person can still see that one was sent.
const SERVICE_LABELS = {
  gift: 'A gift was sent here.',
  giftcode: 'A gift code was sent here.',
  giveaway: 'A giveaway was posted here.',
  giveawayresults: 'A giveaway finished here.',
  prize: 'A prize was awarded here.',
  pinned: 'A message was pinned here.',
  joined: 'Someone joined the chat.',
  left: 'Someone left the chat.',
  callstarted: 'A call started here.',
  callended: 'A call ended here.',
  videocall: 'A video chat happened here.',
  titlechanged: 'The chat title changed.',
  photochanged: 'The chat photo changed.',
  ttlchanged: 'The auto-delete timer changed.',
  screenshot: 'Someone took a screenshot.',
  gamescore: 'A game score was posted.',
  created: 'The chat was created.',
  signedup: 'Someone joined Telegram.',
  historycleared: 'The chat history was cleared.',
  payment: 'A payment was sent.',
  proximity: 'Someone came near.',
  botallowed: 'The bot was allowed to send direct messages.',
  topic: 'The topic changed.',
};

// One glyph per kind of service message, drawn with the same stroke as the
// withheld-media card so the three cards read as one family.
const SERVICE_ICONS = {
  gift: '<path d="M4 9h16v11H4z"/><path d="M2 9h20v4H2z"/><path d="M12 9v11"/><path d="M12 9C9 9 7 8 7 6a2 2 0 014 0c0 2 1 3 1 3z"/><path d="M12 9c3 0 5-1 5-3a2 2 0 00-4 0c0 2-1 3-1 3z"/>',
  pin: '<path d="M9 3h6l-1 6 4 4v2H6v-2l4-4z"/><path d="M12 15v6"/>',
  arrow: '<path d="M4 12h16"/><path d="M14 6l6 6-6 6"/>',
  phone: '<path d="M5 4h4l2 5-3 2a12 12 0 006 6l2-3 5 2v4a2 2 0 01-2 2A17 17 0 013 6a2 2 0 012-2z"/>',
  pencil: '<path d="M4 20h4L20 8l-4-4L4 16z"/>',
  dot: '<circle cx="12" cy="12" r="3"/>',
};

function serviceIconPath(name) {
  if (['gift', 'giftcode', 'giveaway', 'giveawayresults', 'prize'].includes(name)) return SERVICE_ICONS.gift;
  if (name === 'pinned') return SERVICE_ICONS.pin;
  if (name === 'joined' || name === 'left') return SERVICE_ICONS.arrow;
  if (name === 'callstarted' || name === 'callended' || name === 'videocall') return SERVICE_ICONS.phone;
  if (name === 'titlechanged' || name === 'photochanged') return SERVICE_ICONS.pencil;
  return SERVICE_ICONS.dot;
}

// A service message is not a message: it is one line saying what happened. No
// bubble, no avatar, no time, no box - small grey text in the middle of the
// conversation, which is what Telegram draws and what the reader expects. The
// card it replaced put a box around a sentence and gave it a timestamp it does
// not have.
function serviceLineHTML(m) {
  const info = mediaInfoOf(m);
  const isCall = typeof info.name === 'string' && info.kind === 'service' &&
    (info.call_direction || info.call_reason || info.video);
  if (isCall) {
    const duration = mediaDuration(info.duration);
    // The separator belongs to the sentence, not to the number. Inside the
    // number's run the interpunct is a neutral between an Arabic word and a
    // Latin-digit run, so bidi floats it to the far end and the digits end up
    // touching the word. Here the sentence carries " · " and the duration is
    // isolated on its own with the digits' direction.
    const length = duration
      ? ` · <bdi class="call-duration" dir="ltr">${esc(duration)}</bdi>`
      : '';
    return `<div class="service-line call-line${callAttention(info) ? ' call-attention' : ''}"><span dir="auto">${esc(callSentence(info))}${length}</span></div>`;
  }
  const label = t(Object.hasOwn(SERVICE_LABELS, info.name) ? SERVICE_LABELS[info.name] : 'A service message.');
  return `<div class="service-line"><span dir="auto">${esc(label)}</span></div>`;
}

function serviceCardHTML(name) {
  const label = t(Object.hasOwn(SERVICE_LABELS, name) ? SERVICE_LABELS[name] : 'A service message.');
  return `<div class="service-card"><svg viewBox="0 0 24 24" aria-hidden="true">${serviceIconPath(name)}</svg><span class="service-label">${esc(label)}</span></div>`;
}

// A phone call is a service message whose facts are worth drawing: which way
// it went, whether anyone picked up, how long it ran. The core keeps those in
// the media info; a call without them (an older cached row, say) falls back to
// the plain card.
//
// The words are a sentence, not a code. "Incoming call" and "Line busy" name a
// category and leave the person to work out what happened to them; "You
// answered a call" and "The line was busy" say it. One function serves the
// bubble and the chat-list preview, so the two can never disagree.
function callSentence(info) {
  const out = info.call_direction === 'out';
  const video = info.video === true;
  const reason = typeof info.call_reason === 'string' ? info.call_reason : '';
  const call = video ? 'video call' : 'call';
  switch (reason) {
    case 'missed': return t(out ? 'You called, no answer' : `You missed a ${call}`);
    case 'declined': // Older cache entries inferred these from a normal hangup.
    case 'cancelled':
    case 'ended':
      if (!mediaDuration(info.duration)) return t(video ? 'Video call ended' : 'Call ended');
      break;
    case 'busy': return t('The line was busy');
    case 'disconnected': return t(`The ${call} was cut off`);
    case 'migrated': return t('The call moved to a group call');
  }
  if (!mediaDuration(info.duration)) {
    return t(out ? (video ? 'Outgoing video call' : 'Outgoing call') : (video ? 'Incoming video call' : 'Incoming call'));
  }
  return t(out ? (video ? 'You made a video call' : 'You called') : `You answered a ${call}`);
}

// A history/dialog response can include more complete facts than an earlier
// event it is replaying. Call cards have no Telegram edit timestamp; preserve
// known facts rather than treating equal edit timestamps as their version.
function staleCallUpdate(previous, next) {
  if (!previous || next.media_kind !== 'service') return false;
  const incoming = mediaInfoOf(next);
  if (incoming.name !== 'callstarted' && incoming.name !== 'callended') return false;
  if (previous.media_kind !== 'service') return true;
  const old = mediaInfoOf(previous);
  if (old.name !== 'callstarted' && old.name !== 'callended') return true;
  const correctedGuess = incoming.call_reason === 'ended' &&
    (old.call_reason === 'declined' || old.call_reason === 'cancelled');
  return (old.name === 'callended' && incoming.name !== 'callended') ||
    (old.call_direction && old.call_direction !== incoming.call_direction) ||
    (old.call_reason && old.call_reason !== incoming.call_reason && !correctedGuess) ||
    (old.duration || 0) > (incoming.duration || 0) || (old.video === true && incoming.video !== true);
}

// A missed, busy or cut-off call uses an icon as well as color.
function callAttention(info) {
  const reason = typeof info.call_reason === 'string' ? info.call_reason : '';
  return reason === 'missed' || reason === 'busy' || reason === 'disconnected';
}

function callCardHTML(info) {
  const attention = callAttention(info);
  const duration = mediaDuration(info.duration);
  // The length is digits and a colon: left-to-right inside a right-to-left
  // sentence, or the colon and the seconds swap places when it is drawn.
  // The separator travels with the length so a wrapped sentence never leaves a
  // middot dangling at the end of its first line.
  const length = duration ? `<span class="call-duration" dir="ltr"> · ${esc(duration)}</span>` : '';
  return `<div class="service-card call-card${attention ? ' call-attention' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${attention ? CALL_ICONS.missed : CALL_ICONS.phone}</svg><span class="service-label">${esc(callSentence(info))}${length}</span></div>`;
}

const CALL_ICONS = {
  phone: '<path d="M5 4h4l2 5-3 2a12 12 0 006 6l2-3 5 2v4a2 2 0 01-2 2A17 17 0 013 6a2 2 0 012-2z"/>',
  missed: '<path d="M5 4h4l2 5-3 2a12 12 0 006 6l2-3 5 2v4a2 2 0 01-2 2A17 17 0 013 6a2 2 0 012-2z"/><path d="M22 2l-6 6"/><path d="M16 2h6v6"/>',
};

function missingMediaHTML(kind) {
  return `<div class="missing-media"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"/><path d="M4 15l4.5-4.5L13 15l3-3 4 4"/></svg><span class="missing-label">${esc(missingMediaLabel(kind))}</span></div>`;
}

// Older cached rows may identify a type without its payload. In that case
// keep the existing fallback instead of inventing content.
function mapPoint(location) {
  return location && Number.isFinite(location.lat) && Number.isFinite(location.long) &&
    Math.abs(location.lat) <= 90 && Math.abs(location.long) <= 180 ? location : null;
}

function namedMediaHTML(kind, info) {
  if (kind === 'contact' && info.contact && (info.contact.name || info.contact.phone)) {
    const c = info.contact;
    // Contact cards display the number without opening a dialer.
    return `<div class="contact-card">
      <span class="contact-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg></span>
      <span class="contact-name">${esc(String(c.name || t('Contact')))}</span>
      ${c.phone ? `<bdi class="contact-phone">${esc(String(c.phone))}</bdi>` : ''}
    </div>`;
  }
  if (kind === 'geo') {
    const point = mapPoint(info.location);
    const title = mediaSummaryText(info.venue?.title);
    const address = mediaSummaryText(info.venue?.address);
    if (!point && !title && !address) return '';
    const venue = title || address;
    const label = `<span class="location-label">${esc(t(venue ? 'Venue' : point.live ? 'Live location snapshot' : 'Location'))}</span>`;
    const details = venue ? `<div class="location-venue">${label}
      ${title ? `<span class="location-venue-name" dir="auto">${esc(title)}</span>` : ''}
      ${address ? `<span class="location-venue-address" dir="auto">${esc(address)}</span>` : ''}
    </div>` : label;
    let map = '';
    if (point) {
      const { lat, long } = point;
      const coords = `${lat.toFixed(5)}, ${long.toFixed(5)}`;
      const href = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${long}#map=15/${lat}/${long}`;
      map = `${messageLinkTag(safeHref(href), 'location-coords')}${esc(coords)}</a>`;
    }
    return `<div class="location-card">
      <span class="location-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/></svg></span>
      ${details}${map}
    </div>`;
  }
  return '';
}

// A speech bubble with a line through it: the message is gone from Telegram and
// this copy is the only one left. Drawn at 12px, so the stroke is heavy enough to
// read at that size and the pill around it keeps it off the message text.
function deletedMarkIcon() {
  return '<svg class="deleted-mark-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M2.9 3.4h10.2v6.1a1 1 0 0 1-1 1H7.1L4 13.1V10.5h-.1a1 1 0 0 1-1-1z"/>'
    + '<path d="m4.7 11.2 6.6-6.6"/></svg>';
}

function bubbleContent(m) {
  let html = '';
  // A link preview is drawn after the text, the way Telegram shows it, and a
  // preview that only repeats the message text is not drawn at all.
  let after = '';
  if (m.deleted) {
    // An icon rather than the word: one mark reads the same in every language, so
    // Arabic does not need its own word for it. The name stays for a screen
    // reader, and the title explains the whole situation on hover.
    html += `<span class="deleted-mark" role="img" aria-label="${esc(t('deleted'))}" title="${esc(t('The other person deleted this message. Uno kept its own copy.'))}">${deletedMarkIcon()}</span>`;
  }
  let timeOverlaid = false;
  let cinemaPhoto = false;
  const hasCaption = typeof m.text === 'string' && /[^\s\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u.test(m.text);
  const geometry = m.media_kind === 'photo' ? mediaInfoOf(m) : null;
  // A missing photo or sticker is drawn by its own shape, which already says
  // what it is: only the kinds that have no shape at all fall back to the card.
  const missing = Boolean(m.media_kind) && !['photo', 'sticker', 'gif'].includes(m.media_kind) &&
    mediaInfoOf(m).missing === true;
  if (missing) {
    html += missingMediaHTML(m.media_kind);
  } else if (m.media_kind === 'gif') {
    html += animationHTML(m, 'GIF');
  } else if (isVideoSticker(m)) {
    html += animationHTML(m, t('Sticker'));
  } else if (m.media_kind === 'photo' || m.media_kind === 'sticker') {
    // Only single, known-size portrait photos can opt into the Cinema card.
    // This is layout only: use the original preview/viewer and its identity.
    cinemaPhoto = m.media_kind === 'photo' && hasCaption && !m.ttl && !m.deleted &&
      m.noforwards !== 'protected' && !m.pending && !m.failed && !geometry.grouped_id && !geometry.missing &&
      Number.isSafeInteger(geometry.w) && Number.isSafeInteger(geometry.h) && geometry.w > 0 && geometry.h > geometry.w;
    if (cinemaPhoto) html += '<div class="cinema-photo"><div class="cinema-photo-layout">';
    html += inlineImage(m, m.media_kind);
    if (cinemaPhoto) html += '<div class="cinema-photo-copy">';
    timeOverlaid = m.media_kind === 'photo';
  } else if (['video', 'round', 'voice', 'audio'].includes(m.media_kind)) {
    // Nothing is downloaded until the person presses play: a chat full of
    // videos must not start pulling every one of them.
    const info = mediaInfoOf(m);
    // A person wants a size and a length, not a content type.
    const size = info.size ? bytes(info.size) : '';
    const length = mediaDuration(info.duration);
    const sub = [size, length].filter(Boolean).join(' · ');
    const ico = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.5v9l7-4.5-7-4.5z" fill="currentColor"/></svg>';
    if (m.media_kind === 'voice' || m.media_kind === 'audio') {
      const voice = m.media_kind === 'voice';
      const named = !voice && typeof info.name === 'string' && info.name.trim() ? info.name : '';
      const title = named || t('Audio');
      const action = t(voice ? 'Play voice message' : 'Play audio') + (named ? ': ' + named : '');
      // The envelope Telegram carried with the note, or the peaks this device
      // kept from its own recording. Neither is a shape derived from the id.
      const carried = voice ? voiceWaveFromInfo(info) : null;
      const kept = voice ? voiceWave(m.peer_key, m.msg_id) : null;
      const peaks = carried || kept;
      // A voice note says how long it is and nothing more: "Voice message" is a
      // label for a shape everyone already recognises, and the size of a note is
      // not a fact anyone reads. A track keeps its name, its size and its length.
      const facts = voice ? length : sub;
      const bars = voice ? waveSpan(peaks, false) : '';
      html += `<div class="audio-surface">
        <button type="button" class="play ${voice ? 'voice' : 'audio-track'}" data-peer="${esc(m.peer_key)}" data-id="${m.msg_id}"
          data-kind="${esc(m.media_kind)}" data-seconds="${esc(String(info.duration || 0))}" aria-label="${esc(action)}"${facts ? ` aria-describedby="audio-facts-${m.msg_id}"` : ''}>
          <span class="play-ico">${AUDIO_ICON.play}</span>${bars}
          <span class="play-text">${voice ? '' : `<span class="play-title" dir="auto">${esc(title)}</span>`}${facts ? `<span class="play-sub" dir="ltr" id="audio-facts-${m.msg_id}">${esc(facts)}</span>` : ''}</span>
        </button>
        <p class="audio-status" role="status"></p>
      </div>`;
    } else {
      const action = m.media_kind === 'round' ? t('Play video message') : t('Play video');
      const portrait = Number.isFinite(info.w) && Number.isFinite(info.h) && info.w > 0 && info.h > info.w;
      const save = videoSaveControl(m);
      html += `<div class="video-surface${portrait ? ' is-portrait' : ''}">
        <button type="button" class="play video" data-peer="${esc(m.peer_key)}" data-id="${m.msg_id}" data-kind="${esc(m.media_kind)}" aria-label="${esc(action)}"${length || size ? ` aria-describedby="video-facts-${m.msg_id}"` : ''}>
          ${videoPoster(m, info, ico, length, size)}
        </button>
        ${save}
        <div class="video-feedback">
          <span class="video-status" role="status"></span>
          <button type="button" class="video-wait-cancel" hidden>${esc(t('Stop waiting'))}</button>
        </div>
      </div>`;
    }
  } else if (m.media_kind === 'service') {
    const info = mediaInfoOf(m);
    if (typeof info.name === 'string' && info.kind === 'service' &&
        (info.call_direction || info.call_reason || info.video)) {
      html += callCardHTML(info);
    } else {
      html += serviceCardHTML(typeof info.name === 'string' ? info.name : 'other');
    }
  } else if (m.media_kind === 'page') {
    after = pagePreviewHTML(m);
  } else if (m.media_kind === 'dice') {
    const { game, value, rolling, result } = dicePresentation(m);
    html += `<div class="dice-surface" role="img" aria-label="${esc(t(game.label) + ' · ' + result)}">
      <span class="dice-face"${rolling ? ' data-rolling="true"' : ''}>${game.faces(value)}</span>
      <span class="dice-value"${value ? ' dir="ltr"' : ''}>${esc(result)}</span>
    </div>`;
  } else if (m.media_kind === 'poll' && pollInfoOf(m)) {
    html += pollCardHTML(m, m.peer_key);
  } else if (m.media_kind === 'geo' || m.media_kind === 'contact' ||
    m.media_kind === 'poll' || m.media_kind === 'unsupported') {
    // Telegram sent it and Uno cannot draw it: that is Uno's limit, not the
    // sender withholding anything.
    html += namedMediaHTML(m.media_kind, mediaInfoOf(m)) || unsupportedMediaHTML(m.media_kind, mediaInfoOf(m));
  } else if (m.media_kind) {
    const info = mediaInfoOf(m);
    const labels = { audio: 'Audio', round: 'Video message', gif: 'GIF', geo: 'Location',
      contact: 'Contact', poll: 'Poll', dice: 'Dice', unsupported: 'Unsupported attachment', file: 'File' };
    const label = t(Object.hasOwn(labels, m.media_kind) ? labels[m.media_kind] : 'Unsupported attachment');
    const name = m.media_kind !== 'unsupported' && typeof info.name === 'string' && info.name.trim() ? info.name : label;
    const isDocument = m.media_kind === 'file';
    const extension = isDocument && name.match(/\.([a-z0-9]{1,6})$/i)?.[1].toUpperCase();
    const size = Number.isFinite(info.size) && info.size > 0 ? bytes(info.size) : '';
    const facts = [[extension || (name !== label ? label : ''), extension ? 'ltr' : 'auto'],
      [size, 'ltr'], [mediaDuration(info.duration), 'ltr']].filter(([value]) => value);
    // Each fact is isolated so a number cannot be split from its unit, and the
    // group is isolated as a whole with an explicit LTR direction so the facts
    // keep Telegram's order. The group is inline, not a block with dir: the
    // line itself keeps the card's direction, so it sits under the end of the
    // name exactly as it does without any of this.
    const sub = isDocument
      ? `<bdi dir="ltr">${facts.map(([value, dir]) => `<bdi dir="${dir}">${esc(value)}</bdi>`).join(' · ')}</bdi>`
      : esc(facts.map(([value]) => value).join(' · '));
    html += `<div class="file"${isDocument ? ' data-document' : ''}><div class="file-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M14 3v5h5"/><path d="M7 3h7l5 5v13H7z"/></svg></div>
      <div class="file-details"><div class="file-name" dir="auto">${esc(name)}</div>${sub ? `<div class="file-sub">${sub}</div>` : ''}</div></div>`;
  }
  if (hasCaption) {
    html += `<span class="body" dir="auto">${renderText(m)}</span>`;
    const versions = earlierVersions(m);
    // One previous version keeps the line it has always had. More than one
    // opens into the list, because a bubble that grows a paragraph for every
    // edit is a bubble nobody can read; the newest is the one on screen and
    // every older one is one click away with the time it was current.
    if (versions.length === 1) {
      html += `<span class="superseded" title="${esc(t('What this message said before it was edited'))}">${esc(t('was:'))} ${esc(versions[0].text)}</span>`;
    } else if (versions.length > 1) {
      const rows = versions.map((v) => `<span class="superseded">` +
        // No dir on the bdi: a clock reads the way the app's own timestamps
        // read, so "11:40 ص" keeps its number before its marker in Arabic. A
        // forced ltr would put the marker first, which is the one thing an
        // Arabic reader would notice.
        `${v.ts ? `<bdi>${esc(rowTime(v.ts))}</bdi> · ` : ''}${esc(t('was:'))} ${esc(v.text)}</span>`).join('');
      html += `<details class="superseded-history"><summary title="${esc(t('What this message said before it was edited'))}">` +
        `${esc(t('What this message said before it was edited'))}</summary>${rows}</details>`;
    }
  } else if (!m.media_kind) {
    // Nothing arrived for this message: name what Telegram withheld instead of
    // leaving a line that tells nobody anything.
    html += missingMediaHTML('');
  }
  if (cinemaPhoto) html += '</div></div></div>';
  html += after;
  if (!timeOverlaid && !inlineKeyboardHTML(m)) html += bubbleTime(m);
  return html;
}

// The picture's box is laid out from the page's own proportions before a byte
// of it arrives, so a preview that lands a second later fills a space that is
// already there instead of pushing the conversation down when it does. A page
// reports whatever it likes as its size, so the band a chat row can hold is
// bounded at both ends: a tall poster and a wide banner both stay a preview.
function pageRatio(info) {
  const w = Number(info.w);
  const h = Number(info.h);
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0) return '1.9';
  return String(Math.min(2.4, Math.max(1.15, w / h)).toFixed(2));
}

// A link preview is a card: the page's picture, the site's name, the page's
// title and a line about it, and the whole card is the link. It goes under the
// message text, which keeps the address where Telegram put it, and it opens
// through the same handler a link in the text does - the app's own, never the
// browser behind the app's back.
//
// No picture is an ordinary page, not a failure: a page with no image, or one
// whose picture has not arrived, is a card of words. A page Telegram knows
// nothing about still names itself rather than drawing an empty bubble.
function pagePreviewHTML(m) {
  const info = mediaInfoOf(m);
  if (info.pending === true) {
    // A preview Telegram is still generating is a loading state, not a
    // message that lost something: the real preview replaces it when it lands.
    // It carries no address yet, so there is nothing to press.
    return `<div class="page-preview page-pending"><span class="page-site">${esc(t('Loading preview…'))}</span></div>`;
  }
  // The core sends the page's facts flat, the way it sends a photo's; a nested
  // shape is read too so a card is never empty because two halves of this
  // feature were written a day apart.
  const web = info.webpage && typeof info.webpage === 'object' ? info.webpage : {};
  const words = (value) => (typeof value === 'string' ? value.trim() : '');
  const title = words(info.name) || words(web.title);
  const site = words(info.mime) || words(web.site_name);
  const description = words(info.description) || words(web.description);
  const url = words(info.url) || words(web.url);
  // A page's own title is often the address again, and Telegram fills it in
  // when it has nothing better. Saying it twice is worse than not saying it.
  const heading = title !== (m.text || '').trim() ? title : '';
  const picture = Number(info.photo_id) > 0 || Number(web.photo_id) > 0;
  const host = linkHost(url);
  const kicker = site || host || (heading || description || picture ? '' : t('Link preview'));
  const media = picture
    ? `<span class="page-media" data-state="new" style="--page-ratio: ${pageRatio(info)}"><img data-page-media="${esc(viewerMediaPath(m.peer_key, m.msg_id, true))}" alt="" hidden /></span>`
    : '';
  const lines = (kicker ? `<span class="page-site">${esc(kicker)}</span>` : '') +
    (heading ? `<span class="page-title">${esc(heading)}</span>` : '') +
    (description ? `<span class="page-desc">${esc(description)}</span>` : '');
  if (!lines) return '';
  // A page with a picture, a title or a line about it is a card. A page that
  // is only an address is a caption: a bordered box with one word in it reads
  // as a card that failed to load.
  const sole = !picture && !heading && !description;
  const name = sole ? 'page-preview page-sole' : 'page-preview';
  const href = safeHref(url);
  const open = href ? messageLinkTag(href, name) : `<div class="${name}">`;
  return `${open}${media}<span class="page-body">${lines}</span>${href ? '</a>' : '</div>'}`;
}

// linkHost is the readable part of a link preview's address, or empty when the
// address is missing or cannot be parsed.
function linkHost(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// Entity tags, keyed by the type the core sends.
const ENTITY_TAGS = {
  bold: ['<b>', '</b>'],
  italic: ['<i>', '</i>'],
  underline: ['<u>', '</u>'],
  strike: ['<s>', '</s>'],
  code: ['<code class="inline">', '</code>'],
  pre: ['<pre class="block">', '</pre>'],
  quote: ['<span class="qblock">', '</span>'],
  mention: ['<span class="mention">', '</span>'],
  hashtag: ['<span class="mention">', '</span>'],
  cashtag: ['<span class="mention">', '</span>'],
  command: ['<span class="mention">', '</span>'],
  // A card number and a TON address are things to read, not things to open.
  bankcard: ['<code class="inline">', '</code>'],
  tonaddress: ['<code class="inline">', '</code>'],
  // Telegram's edit diff: what was added, what was removed, and a replacement,
  // which is the removed text followed by the added one.
  diffadd: ['<ins class="diff-add">', '</ins>'],
  diffdel: ['<del class="diff-del">', '</del>'],
  diffreplace: ['<span class="diff-replace">', '</span>'],
};

// safeHref decides what a message is allowed to link to. Anything else - and
// javascript: above all - is rendered as text: a link in a chat must not be
// able to run code in the app's own origin, where the core bridge lives.
function safeHref(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/^(?:t\.me|telegram\.me|telegram\.dog|[a-z0-9_]+\.t\.me)\//i.test(value)) return 'https://' + value;
  // Relative and protocol-relative forms have no business in a chat message.
  if (/^\/\/|^\//.test(value)) return '';
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  if (!m) return '';
  const scheme = m[1].toLowerCase();
  if (scheme === 'http' || scheme === 'https') return value;
  // A phone number Telegram marked as an entity is a number to dial, and the
  // operating system shows the dialer before anything happens.
  if (scheme === 'mailto' || scheme === 'tg' || scheme === 'tel') return value;
  return '';
}

function messageLinkTag(href, className = '') {
  // Even a middle-click must not pass a Telegram command to the OS. An
  // inert hash anchors these links; the app routes the actual URL itself.
  const cls = className ? ` class="${esc(className)}"` : '';
  return /^tg:/i.test(href)
    ? `<a href="#telegram-link"${cls} data-telegram-link="${esc(href)}">`
    : `<a href="${esc(href)}"${cls} target="_blank" rel="noreferrer">`;
}

function tagFor(e, m) {
  if (e.t === 'custom') {
    // The span holds the plain emoji the entity wraps until the document is
    // drawn, so a failed or slow load leaves a real character, never a hole.
    if (!e.doc) return null;
    return [`<span class="cemoji" data-doc="${esc(e.doc)}">`, '</span>'];
  }
  if (e.t === 'quote' && e.collapsed) return ['<span class="qblock collapsed">', '</span>'];
  if (e.t === 'date' && Number.isFinite(e.date) && e.date > 0) {
    const iso = new Date(e.date * 1000).toISOString();
    return [`<time datetime="${esc(iso)}">`, '</time>'];
  }
  if (e.t === 'spoiler') {
    // Keep independent reveal decisions across redraws of this message.
    const revealed = m?.spoilers?.includes(e.o) === true;
    const label = esc(t('Press to reveal'));
    return [
      `<span class="spoiler${revealed ? ' revealed' : ''}" role="button" tabindex="0"` +
      ` aria-pressed="${revealed}" data-spoiler="${esc(e.o)}"` +
      (revealed ? '>' : ` aria-label="${label}" title="${label}">`),
      '</span>',
    ];
  }
  if (e.t === 'texturl') {
    const href = safeHref(e.u);
    if (!href) return null;
    return [messageLinkTag(href), '</a>'];
  }
  if (e.t === 'url') return ['<a href="', '</a>']; // filled in by the caller
  if (e.t === 'email') return ['<a href="mailto:', '</a>'];
  return ENTITY_TAGS[e.t] || null;
}

// renderText applies Telegram's entity spans to a message body. Offsets are
// UTF-16 code units, which is exactly how JavaScript indexes strings, so the
// spans can be applied directly. Everything is escaped as it is emitted.
/* A poll card has to be readable and votable. The poll itself travels in
   media_json: the question with its entities, every answer with the vote token
   to send back, and the results keyed by the same tokens. The bars are rounded
   by largest remainder, so four equal answers read 25/25/25/25 rather than
   24/25/25/26, and a vote is one in flight per message so a double click cannot
   send twice. */
function pollInfoOf(m) {
  const info = mediaInfoOf(m);
  const poll = info && typeof info.poll === 'object' && info.poll ? info.poll : null;
  return poll && Array.isArray(poll.answers) && poll.answers.length ? poll : null;
}

function pollRows(poll) {
  const results = poll && poll.results && Array.isArray(poll.results.answers) ? poll.results.answers : [];
  const byOption = new Map(results.map((r) => [String(r.option || ''), r]));
  return (poll.answers || []).map((a) => {
    const option = String(a.option || '');
    const row = byOption.get(option) || {};
    return {
      option,
      text: String(a.text || ''),
      entities: String(a.entities || ''),
      voters: Math.max(0, Number(row.voters) || 0),
      chosen: row.chosen === true,
      correct: row.correct === true,
    };
  });
}

// Largest remainder: floor every share, then hand the missing points to the
// answers with the biggest fractions, in answer order on a tie.
function pollPercents(rows) {
  const voters = rows.map((r) => Math.max(0, Number(r.voters) || 0));
  const total = voters.reduce((a, b) => a + b, 0);
  if (!total) return rows.map(() => 0);
  const exact = voters.map((v) => (v * 100) / total);
  const out = exact.map((v) => Math.floor(v));
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, rem: v - Math.floor(v) }))
    .sort((a, b) => (b.rem - a.rem) || (a.i - b.i));
  for (let k = 0; k < order.length && left > 0; k += 1, left -= 1) out[order[k].i] += 1;
  return out;
}

function pollClosed(poll, now = Date.now()) {
  if (!poll) return true;
  if (poll.closed === true) return true;
  const close = Number(poll.close_date) || 0;
  return close > 0 && close * 1000 <= now;
}

function pollKeyOf(peer, msgID) {
  return `${peer}:${msgID}`;
}

// A partial result omits the account's own answer, so "no marks" there means
// unknown, not "you have not voted". Reading it as no vote is what makes the
// next click do the wrong thing.
function pollChoice(poll) {
  const results = poll && poll.results;
  if (!results) return ['', false];
  const chosen = (results.answers || []).find((a) => a.chosen === true);
  // A partial result can still mark the answer this account chose, and that
  // mark is evidence even when the counts around it are not final.
  if (chosen) return [String(chosen.option || ''), true];
  if (results.min === true) return ['', false];
  return ['', true];
}

// A poll whose rules this build does not implement is drawn and left alone:
// open answers, a subscribers-only audience and a country list have no control
// here, and the core refuses them too.
function pollRestricted(poll) {
  if (!poll) return true;
  if (poll.open_answers === true || poll.subscribers_only === true) return true;
  return Array.isArray(poll.countries_iso2) && poll.countries_iso2.length > 0;
}

// Only the single-choice, open, unclosed poll can be answered in this build.
// Everything else is drawn and left alone, here and at the core boundary.
function pollVotable(poll) {
  if (!poll || pollClosed(poll)) return false;
  if (poll.multiple_choice === true || poll.quiz === true || pollRestricted(poll)) return false;
  const [chosen, choiceKnown] = pollChoice(poll);
  // "A vote is cast" is not "the choice is known": a full, empty result knows
  // there is no vote and still allows the first one. An unknown result
  // authorizes nothing, because the next click cannot be taken back.
  const voted = choiceKnown && chosen !== '';
  if (poll.revoting_disabled === true && (voted || !choiceKnown)) return false;
  return true;
}

function pollCardHTML(m, peer) {
  const poll = pollInfoOf(m);
  if (!poll) return '';
  const rows = pollRows(poll);
  const percents = pollPercents(rows);
  const closed = pollClosed(poll);
  // Telegram's "hide results until the poll closes": until it closes the
  // counts are withheld, so a zero is not "nobody voted" — it is "not shown
  // yet". The card says so instead of drawing empty bars and "0 votes".
  const resultsHidden = poll.hide_results_until_close === true && !closed;
  const sending = state.pollVotes.has(pollKeyOf(peer, m.msg_id));
  const total = Number(poll.results && poll.results.total) || rows.reduce((n, r) => n + r.voters, 0);
  const [chosen, choiceKnown] = pollChoice(poll);
  const votable = pollVotable(poll) && !sending;
  const meta = [];
  if (resultsHidden) meta.push(t('Results hidden until closed'));
  else meta.push(total === 1 ? t('1 vote') : `${total} ${t('votes')}`);
  meta.push(poll.public_voters === true ? t('Public') : t('Anonymous'));
  if (closed) meta.push(t('Closed'));
  if (poll.quiz === true) meta.push(t('Quiz'));
  if (poll.multiple_choice === true) meta.push(t('Multiple answers'));
  if (!closed && (poll.quiz === true || poll.multiple_choice === true || pollRestricted(poll))) meta.push(t('Display only'));
  if (!resultsHidden && poll.results && poll.results.min === true) meta.push(t('Partial results'));
  const question = { text: String(poll.question || ''), entities: String(poll.question_entities || '') };
  const answers = rows.map((row, i) => {
    const marks = [];
    if (choiceKnown && row.option === chosen) {
      marks.push(`<span class="poll-mark" aria-label="${esc(t('Your answer'))}">✓</span>`);
    }
    if (poll.quiz === true && row.correct && choiceKnown) {
      marks.push(`<span class="poll-mark correct" aria-label="${esc(t('Correct answer'))}">✓</span>`);
    }
    if (poll.quiz === true && row.option === chosen && !row.correct && choiceKnown) {
      marks.push(`<span class="poll-mark wrong" aria-label="${esc(t('Wrong answer'))}">✗</span>`);
    }
    // The row is not the control. The text keeps its links and its own clicks,
    // and the vote is its own button, reachable by keyboard.
    const picked = choiceKnown && row.option === chosen;
    const control = votable
      ? `<button type="button" class="poll-vote${picked ? ' picked' : ''}" data-poll-vote="${esc(row.option)}"`
        + ` aria-pressed="${picked ? 'true' : 'false'}"`
        + ` aria-label="${esc(picked ? t('Retract your vote') : `${t('Vote for')} ${row.text}`)}">`
        + `${picked ? '✓' : '○'}</button>`
      : '';
    const label = { text: row.text, entities: row.entities };
    return `<li class="poll-answer${picked ? ' chosen' : ''}${votable ? '' : ' locked'}" data-poll-option="${esc(row.option)}"`
      + `${votable ? '' : ' aria-disabled="true"'}>`
      + `<span class="poll-bar" style="width:${resultsHidden ? 0 : percents[i]}%"></span>`
      + `<span class="poll-label">${renderText(label)}</span>`
      + (resultsHidden ? '' : `<span class="poll-pct" dir="ltr">${percents[i]}%</span>`
        + `<span class="poll-voters" dir="ltr">${row.voters}</span>`)
      + `${marks.join('')}${control}</li>`;
  }).join('');
  return `<div class="poll-card${closed ? ' closed' : ''}" data-poll-id="${esc(String(poll.id || ''))}">`
    + `<div class="poll-question">${renderText(question)}</div>`
    + `<ul class="poll-answers">${answers}</ul>`
    + `<div class="poll-meta">${meta.map((x) => `<span>${esc(x)}</span>`).join(' · ')}</div>`
    + `</div>`;
}

// One vote in flight per message, painted before the request so a double click
// cannot send twice, and cleared when the answer arrives. An empty list
// retracts, which is what Telegram's sendVote means by no options.
async function sendPollVote(peer, msgID, option) {
  const key = pollKeyOf(peer, msgID);
  if (state.pollVotes.has(key)) return;
  const m = state.messages.find((x) => x.msg_id === msgID && x.peer_key === peer);
  const poll = m && pollInfoOf(m);
  if (!poll || !pollVotable(poll)) return;
  const rows = pollRows(poll);
  // The option has to be one of this poll's own answers, not merely a string
  // that arrived in a click.
  if (!rows.some((r) => r.option === option)) return;
  const [chosenOption, choiceKnown] = pollChoice(poll);
  const retract = choiceKnown && chosenOption === option;
  const already = choiceKnown && chosenOption !== '' ? { option: chosenOption } : null;
  const options = retract ? [] : [option];
  const before = m.media_json;
  // Optimistic paint: the chosen answer moves now, and comes back if the vote
  // is refused.
  const painted = { ...poll, results: { ...(poll.results || { total: 0 }), answers: rows.map((r) => ({
    option: r.option, voters: Math.max(0, r.voters + (retract ? (r.chosen ? -1 : 0) : (r.option === option ? 1 : (r.chosen ? -1 : 0)))),
    chosen: retract ? false : r.option === option,
    correct: r.correct,
  })) } };
  painted.results.total = Math.max(0, (Number(poll.results && poll.results.total) || 0) + (retract ? -1 : (already ? 0 : 1)));
  m.media_json = JSON.stringify({ ...mediaInfoOf(m), poll: painted });
  state.pollVotes.set(key, option);
  renderMessages();
  try {
    await api('/api/vote', { method: 'POST', body: JSON.stringify({ peer, msg_id: msgID, options }) });
  } catch (err) {
    m.media_json = before;
    toast(err && err.message ? err.message : t('Could not vote'));
  } finally {
    state.pollVotes.delete(key);
    renderMessages();
  }
}

function bindPollVotes() {
  // Only the vote control votes. A link inside an answer is a link, and it has
  // to navigate rather than send a vote.
  $('#messages').addEventListener('click', (event) => {
    const control = event.target.closest('[data-poll-vote]');
    if (!control) return;
    const message = control.closest('.msg');
    if (!message || !state.active) return;
    event.preventDefault();
    event.stopPropagation();
    sendPollVote(state.active, Number(message.dataset.id), control.dataset.pollVote);
  });
}

function renderText(m) {
  const text = m.text || '';
  let ents = [];
  try { ents = JSON.parse(m.entities || '[]') || []; } catch (e) { ents = []; }
  ents = ents.filter((e) => e && e.l > 0 && e.o >= 0 && e.o + e.l <= text.length);
  if (!ents.length) return esc(text);

  // Open the longer entity first when two start at the same offset, so nested
  // spans cannot cross, and close before opening at a shared point.
  ents.sort((a, b) => a.o - b.o || b.l - a.l);
  const marks = new Map();
  const at = (i) => { if (!marks.has(i)) marks.set(i, { open: [], close: [] }); return marks.get(i); };
  for (const e of ents) {
    if (e.t === 'url' || e.t === 'email' || e.t === 'phone') {
      const raw = text.slice(e.o, e.o + e.l);
      const href = safeHref(e.t === 'email' ? 'mailto:' + raw : e.t === 'phone' ? 'tel:' + raw : raw);
      if (!href) continue;
      at(e.o).open.push(messageLinkTag(href));
      at(e.o + e.l).close.push('</a>');
      continue;
    }
    const tag = tagFor(e, m);
    if (!tag) continue;
    at(e.o).open.push(tag[0]);
    at(e.o + e.l).close.push(tag[1]);
  }
  const points = Array.from(marks.keys()).sort((a, b) => a - b);
  let out = '';
  let cursor = 0;
  for (const p of points) {
    if (p > cursor) out += esc(text.slice(cursor, p));
    const mk = marks.get(p);
    // Adjacent entities must close before the next spoiler or link starts.
    out += mk.close.reverse().join('');
    out += mk.open.join('');
    cursor = p;
  }
  if (cursor < text.length) out += esc(text.slice(cursor));
  return out;
}

function bindSpoilers() {
  const history = $('#messages');
  function reveal(event) {
    const mark = event.target.closest?.('.spoiler:not(.revealed)');
    if (!mark || !event.isTrusted || state.selectMode) return;
    // The first press only reveals, even if the spoiler covers a link.
    event.preventDefault();
    event.stopImmediatePropagation();
    mark.classList.add('revealed');
    mark.setAttribute('aria-pressed', 'true');
    mark.removeAttribute('title');
    mark.removeAttribute('aria-label');
    const id = Number(mark.closest('.msg')?.dataset.id);
    const msg = state.messages.find((m) => m.msg_id === id);
    const offset = Number(mark.dataset.spoiler);
    if (msg && Number.isSafeInteger(offset)) {
      msg.spoilers = Array.from(new Set([...(msg.spoilers || []), offset]));
    }
  }
  history.addEventListener('click', reveal);
  history.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') reveal(event);
  });
}

// Custom emoji are documents, not characters: the entity only carries an id.
// They are fetched in one batch per render pass and deduped by id, because a
// message full of premium emoji must not become a request each. What arrives
// decides how it is drawn: a still picture becomes an img, a WebM becomes a
// video, and anything this build cannot draw (a .tgs) keeps the character the
// entity wrapped.
const CUSTOM_EMOJI_BATCH = 24;
const CUSTOM_EMOJI_ART_LIMIT = 512;
// The same bytes are also in the DOM as data URLs, so a count alone is not a
// ceiling. Base64 is a third larger than the bytes, so this is roughly six
// megabytes of pictures.
const CUSTOM_EMOJI_ART_BYTES = 8 << 20;
const CUSTOM_EMOJI_DEFERRED_RETRIES = 3;
// One cache, keyed by document id, holding the bytes themselves. A row rendered
// later is drawn from it instead of asking again. A document that fails to come
// down is never stored here: the span stays unpainted so a later pass asks for
// it again, its failure count is kept separately, and after three tries the
// plain character stays, at the cost of one request per later render, because
// the count is keyed by id and only cleared when a document finally arrives. The
// cache is bounded and belongs to one signed-in account.
let customEmojiArt = new Map();
let customEmojiFailures = new Map();
let customEmojiPending = false;
let customEmojiAgain = false;
let customEmojiDeferredTries = 0;
let customEmojiRounds = 0;
// How many times one render may re-enter to paint the rest of its ids.
const CUSTOM_EMOJI_MAX_ROUNDS = 8;
// A document that fails is retried this many times before the character stays.
const CUSTOM_EMOJI_FAIL_LIMIT = 3;

// Trim by count and by bytes, oldest first: the map is a cache, and a long
// session with hundreds of animated emoji must not hold all of them.
// A video document holds a blob URL, and a blob URL pins its bytes for the
// life of the page until it is revoked. Evicting the entry alone would keep
// those bytes and make a second blob when the document is asked for again, so
// the cap would bound nothing for video.
function releaseCustomEmoji(one) {
  if (one && one.blobUrl) {
    URL.revokeObjectURL(one.blobUrl);
    one.blobUrl = '';
  }
}

function dropCustomEmojiArt(id) {
  const one = customEmojiArt.get(id);
  if (!one) return;
  releaseCustomEmoji(one);
  customEmojiArt.delete(id);
}

function trimCustomEmojiArt() {
  let bytes = 0;
  for (const one of customEmojiArt.values()) bytes += (one?.data?.length || 0);
  while (customEmojiArt.size > 1 &&
    (customEmojiArt.size > CUSTOM_EMOJI_ART_LIMIT || bytes > CUSTOM_EMOJI_ART_BYTES)) {
    const [id, one] = customEmojiArt.entries().next().value;
    bytes -= (one?.data?.length || 0);
    dropCustomEmojiArt(id);
  }
}

function resetCustomEmojiCache() {
  for (const one of customEmojiArt.values()) releaseCustomEmoji(one);
  customEmojiArt = new Map();
  customEmojiFailures = new Map();
  customEmojiRounds = 0;
  customEmojiAgain = false;
  customEmojiDeferredTries = 0;
}

// Nothing hands a media element a data: URL here: the page's own CSP allows
// media-src 'self' blob: and loopback http, and no data:. Images are fine,
// video is not, so video bytes become a blob URL, cached on the entry so the
// same document is converted once.
function blobUrlFromBase64(data, mime) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

function customEmojiSrc(one) {
  const mime = String(one.mime || '');
  if (/^video\/(webm|mp4)$/i.test(mime)) {
    if (!one.blobUrl) one.blobUrl = blobUrlFromBase64(one.data, mime);
    return one.blobUrl;
  }
  return `data:${mime};base64,${one.data}`;
}

function drawCustomEmoji(el, one) {
  if (!one || one.error || typeof one.data !== 'string') return;
  const mime = String(one.mime || '');
  const isVideo = /^video\/(webm|mp4)$/i.test(mime);
  if (!isVideo && !/^image\//i.test(mime)) {
    el.dataset.painted = '1'; // a .tgs: the character stays
    return;
  }
  const src = customEmojiSrc(one);
  el.textContent = '';
  const media = isVideo
    ? Object.assign(document.createElement('video'), { src, autoplay: true, loop: true, muted: true, playsInline: true })
    : Object.assign(document.createElement('img'), { src, alt: '' });
  el.append(media);
  el.dataset.painted = '1';
}

function paintCustomEmoji() {
  // A render that lands while a batch is in flight is not dropped: it sets a
  // flag and the batch runs again when this one finishes.
  if (customEmojiPending) { customEmojiAgain = true; return; }
  const spans = [...document.querySelectorAll('#messages .cemoji[data-doc]')]
    .filter((el) => !el.dataset.painted);
  if (!spans.length) return;
  const need = [];
  for (const el of spans) {
    const id = el.dataset.doc;
    if (customEmojiArt.has(id)) { drawCustomEmoji(el, customEmojiArt.get(id)); continue; }
    need.push(id);
  }
  const ids = [...new Set(need)].slice(0, CUSTOM_EMOJI_BATCH);
  if (!ids.length) return;
  customEmojiPending = true;
  api(`/api/emoji?doc=${ids.map(encodeURIComponent).join(',')}`).then((reply) => {
    const found = reply?.emoji || {};
    for (const id of ids) {
      const one = Object.hasOwn(found, id) ? found[id] : { error: 'not available' };
      if (one && one.error) {
        // A transient failure must not be final: the span stays unpainted so a
        // later pass asks again, and after a few tries the character stays put
        // rather than the page asking for ever.
        const tries = (customEmojiFailures.get(id) || 0) + 1;
        customEmojiFailures.set(id, tries);
        for (const el of document.querySelectorAll(`#messages .cemoji[data-doc="${CSS.escape(id)}"]`)) {
          if (tries >= CUSTOM_EMOJI_FAIL_LIMIT) el.dataset.painted = '1';
        }
        continue;
      }
      customEmojiFailures.delete(id);
      customEmojiArt.set(id, one);
      for (const el of document.querySelectorAll(`#messages .cemoji[data-doc="${CSS.escape(id)}"]`)) {
        drawCustomEmoji(el, one);
      }
    }
    trimCustomEmojiArt();
    // Deferred ids did not fit the server's byte budget: drop them and ask
    // again in this same pass rather than waiting for a render that may never
    // come. Bounded, so a server that always defers cannot spin.
    const deferred = reply?.deferred || [];
    for (const id of deferred) {
      dropCustomEmojiArt(String(id));
      for (const el of document.querySelectorAll(`#messages .cemoji[data-doc="${CSS.escape(String(id))}"]`)) {
        delete el.dataset.painted;
      }
    }
    if (!deferred.length) customEmojiDeferredTries = 0;
    else if (customEmojiDeferredTries < CUSTOM_EMOJI_DEFERRED_RETRIES) {
      customEmojiDeferredTries++;
      customEmojiAgain = true;
    }
  }).catch(() => {
    // A failed batch is not remembered, so the next pass retries it.
    for (const id of ids) dropCustomEmojiArt(id);
  }).finally(() => {
    customEmojiPending = false;
    if (customEmojiAgain) {
      customEmojiAgain = false;
      customEmojiRounds = 0;
      paintCustomEmoji();
      return;
    }
    // More than one batch was needed: 24 ids went in this pass and the rest of
    // the row is still plain characters. Re-enter until nothing is left, with a
    // bound so a document that never resolves cannot spin.
    if (customEmojiRounds < CUSTOM_EMOJI_MAX_ROUNDS &&
      document.querySelector('#messages .cemoji[data-doc]:not([data-painted])')) {
      customEmojiRounds++;
      paintCustomEmoji();
      return;
    }
    customEmojiRounds = 0;
  });
}

function quoteText(m) {
  return clipText(m.text || m.media_kind || '', 120);
}

function quoteHTML(m) {
  if (!m.reply_to) return '';
  const target = state.messages.find((x) => x.msg_id === m.reply_to);
  // A quote is a way back to the message it quotes, so it is a button whether
  // or not that message is loaded yet: pressing it is what fetches it.
  const go = `type="button" class="quote" data-quote="${m.reply_to}" title="${esc(t('Go to the original message'))}"`;
  if (!target) {
    // The message being quoted is usually outside the page that is loaded. The
    // core sent its name and first line with the page, so the quote prints them
    // now: pressing it is a way back to the message, never the thing that makes
    // the quote readable.
    const preview = state.replies?.[replyScope(m.peer_key)]?.[m.reply_to];
    if (preview) {
      const who = preview.out ? t('You') : (preview.name || t('Reply'));
      const line = preview.text || preview.kind || '';
      return `<button ${go}><span class="quote-name">${esc(who)}</span><span class="quote-text">${esc(clipText(line, 120))}</span></button>`;
    }
    return `<button ${go}><span class="quote-name">${esc(t('Reply'))}</span><span class="quote-text">${esc(t('Press to load the original message'))}</span></button>`;
  }
  const who = target.out ? t('You') : peerTitle(peerOf(target.sender_key));
  return `<button ${go}><span class="quote-name">${esc(who)}</span><span class="quote-text">${esc(quoteText(target))}</span></button>`;
}

// A quote jump fetches history directly instead of riding the scroll path, and
// it holds what it fetched until it knows the message is there. A failed jump
// therefore changes nothing: no rows added, no window moved, one sentence said.
// Landing on the exact message or saying it is gone are the only two outcomes.
async function jumpToQuote(msgID) {
  if (!Number.isSafeInteger(msgID) || msgID <= 0) return;
  const load = state.chatLoad, key = state.active, scope = chatMenuScope();
  const current = () => state.chatLoad === load && state.active === key &&
    chatMenuScope() === scope && !accountView.changing;
  if (state.messages.some((m) => m.msg_id === msgID && !hiddenTimedService(m))) return landOnMessage(msgID);
  const collected = [];
  let cursor = state.historyBefore ?? state.messages[0]?.msg_id ?? 0;
  let found = false;
  let exhausted = false, hiddenTarget = false;
  let pages = 0;
  while (current() && !found && cursor && state.hasMore && pages < 40) {
    pages++;
    let data;
    try {
      data = await api(historyPageURL(key, cursor));
    } catch (err) {
      if (current()) toast(err.message, true);
      return;
    }
    if (!current()) return;
    const snapshot = Array.isArray(data.messages) ? data.messages : [];
    const next = wireHistoryCursor(data, cursor);
    if (state.historyBefore !== null && next === null) {
      toast(t('Could not load this chat.'), true);
      return;
    }
    const pageRows = snapshot
      .filter((m) => m?.peer_key === key && Number.isSafeInteger(m.msg_id) && m.msg_id > 0 && m.msg_id < cursor)
      .sort((a, b) => a.msg_id - b.msg_id);
    if (!pageRows.length && next > 0) {
      cursor = next;
      continue;
    }
    if (!pageRows.length) {
      // History ends here, but that is only written down if the pages are kept
      // below: a failed jump must leave the chat exactly as it was, including
      // whether it can still load history.
      exhausted = !data.refresh_failed && !snapshot.length;
      break;
    }
    const older = pageRows.filter((m) => !hiddenTimedService(m));
    found = older.some((m) => m.msg_id === msgID);
    hiddenTarget = !found && pageRows.some((m) => m.msg_id === msgID && hiddenTimedService(m));
    if (hiddenTarget) break;
    rememberPeers(data.peers || {});
    collected.unshift(...older);
    // Even when every valid row on a page is hidden, its cursor can advance.
    cursor = next ?? pageRows[0].msg_id;
    exhausted = cursor === 0;
  }
  if (!current()) return;
  // A timer can be learned while a later page is pending. Check previously
  // staged rows again instead of rolling that privacy decision back.
  const retained = collected.filter((m) => !hiddenTimedService(m));
  if (!found || !retained.some((m) => m.msg_id === msgID)) {
    // Nothing is written: no rows, no window, and state.hasMore is left alone.
    // A message older than the page cap is not a message that is gone, and
    // saying it is gone is a lie the reader cannot check.
    toast(!found && !hiddenTarget && pages >= 40
      ? t('That message is further back than this build can scroll. Open the chat and scroll up.')
      : t('That message is not in this chat any more.'), true);
    return;
  }
  state.messages = retained.concat(state.messages);
  if (state.historyBefore !== null) state.historyBefore = cursor;
  // The pages are in memory now, so knowing that history ends here is true.
  if (exhausted) state.hasMore = false;
  landOnMessage(msgID);
}

// Put the window on one message and make it the thing the eye finds.
function landOnMessage(msgID) {
  const at = state.messages.findIndex((m) => m.msg_id === msgID);
  if (at < 0) return;
  renderMessages(Math.max(0, at - 2));
  const row = document.querySelector(`#messages .msg[data-id="${msgID}"]`);
  if (!row) {
    toast(t('That message is not in this chat any more.'), true);
    return;
  }
  row.scrollIntoView({ block: 'center' });
  row.classList.add('linked');
  setTimeout(() => row.classList.remove('linked'), 2400);
}

function startReply(msgID) {
  const target = state.messages.find((x) => x.msg_id === msgID);
  if (!target) return;
  state.replyTo = target.msg_id;
  renderReplyText(target);
  $('#reply-bar').hidden = false;
  $('#composer').focus();
}

function renderReplyText(target) {
  const who = target.out ? t('you') : peerTitle(peerOf(target.sender_key), t('them'));
  $('#reply-text').textContent = `${t('Replying to {who}').replace('{who}', () => who)}: ${clipText(target.text || target.media_kind || '', 80)}`;
}

function startForward(msgID) {
  state.searchRequest++;
  const ids = Array.isArray(msgID) ? [...msgID] : [msgID];
  const view = { ids, from: state.active, load: state.chatLoad, account: signedInAccount(),
    scope: chatMenuScope(), selection: state.selectMode ? state.selection : null };
  state.forwardIDs = ids;
  state.forwardID = state.forwardIDs[0];
  $('#overlay').hidden = false;
  $('#palette-input').value = '';
  $('#palette-input').placeholder = t('Forward to which chat?');
  // A chat picker has no attachment filters and no message count.
  state.searchSnapshot = null;
  renderSearchFilters();
  $('#palette-count').textContent = '';
  const rows = state.dialogs
    .filter((d) => d.peer.key !== state.active)
    .map((d) => `<button class="hit" data-forward-to="${esc(d.peer.key)}">
        <div class="hit-title">${esc(peerTitle(d.peer, t('Unnamed')))}</div>
        <div class="hit-text">${esc(d.peer.kind)}</div>
      </button>`).join('');
  $('#palette-results').innerHTML = rows || `<div class="hit-empty">${esc(t('No other chats yet.'))}</div>`;
  $$('#palette-results .hit').forEach((b) => {
    const destination = b.dataset.forwardTo;
    b.addEventListener('click', () => doForward(view, destination));
  });
  $('#palette-input').focus();
}

// forwardRefusal maps the core's refusals to the strings this page shows, so a
// refusal is translated like everything else. An unknown sentence is returned
// as it arrived rather than swallowed.
function forwardRefusal(message) {
  if (String(message || '') === 'One of these messages is protected and cannot be forwarded.') {
    return t('One of these messages is protected and cannot be forwarded.');
  }
  return '';
}

async function doForward(view, toKey) {
  // Closing or replacing this picker retires its buttons before any await.
  if (!state.forwardID || state.forwardIDs !== view.ids || $('#overlay').hidden) return;
  const { ids, from, selection } = view;
  const current = () => !accountView.changing && view.account && view.account === signedInAccount() &&
    view.scope === chatMenuScope() && from === state.active && view.load === state.chatLoad;
  const destination = state.dialogs.find(d => d.peer.key === toKey);
  const selected = new Set(ids);
  const messages = state.messages.filter(m => selected.has(m.msg_id));
  const sameSelection = () => !selection || (state.selectMode && state.selection === selection &&
    selection.size === ids.length && ids.every(id => selection.has(id)));
  closeOverlays();
  if (!current()) return;
  if (!destination || toKey === from || !sameSelection() || selected.size !== ids.length ||
      messages.length !== ids.length || messages.some((m, i) => !selectableMessage(m) ||
        m.msg_id !== ids[i] || m.msg_id > 2147483647 || m.ttl || m.media_kind === 'service')) {
    toast(t('Select a message first'), true);
    return;
  }
  // A row the app already knows is protected is refused here, without a request:
  // the answer is known, and asking again would spend a round trip to be told
  // what this window was already told. An unknown row is not refused - the core
  // decides at send, where the answer can be made fresh - so his history stays
  // forwardable while rows are still unknown.
  if (messages.some(m => m.noforwards === 'protected')) {
    toast(t('One of these messages is protected and cannot be forwarded.'), true);
    return;
  }
  if (selection) { selectionBusy = selection; renderSelection(); }
  try {
    const data = await api('/api/forward', { method: 'POST', body: JSON.stringify({ from, to: toKey, ids }) });
    if (!current()) return;
    const rows = data?.messages;
    if (!Array.isArray(rows) || rows.length !== ids.length ||
        rows.some(m => m?.peer_key !== toKey || m.deleted || !Number.isInteger(m.msg_id) ||
          m.msg_id <= 0 || m.msg_id > 2147483647) || new Set(rows.map(m => m.msg_id)).size !== ids.length) {
      toast(t('Could not confirm the result. Check the chat before trying again.'), true);
      return;
    }
    if (selection && sameSelection()) stopSelect(true);
    toast(t('Forwarded') + ' to ' + peerTitle(destination.peer, t('Unnamed')));
  } catch (err) {
    // The core refuses a protected forward with a sentence, and it arrives as
    // the server's English. It goes through the same table as every other
    // string the page shows, so an Arabic window does not answer in English.
    if (current()) toast(t(forwardRefusal(err && err.message) || err.message), true);
  } finally {
    if (selection && selectionBusy === selection) {
      selectionBusy = null;
      if (current() && sameSelection()) renderSelection();
    }
  }
}

const pendingEdits = new Set();
let editRevision = 0;

function startEdit(msgID, target = state.messages.find(x => x.msg_id === msgID && x.peer_key === state.active)) {
  if (!target || !target.text) return;
  editRevision++;
  state.editing = msgID;
  state.replyTo = null;
  $('#reply-bar').hidden = true;
  const box = $('#composer');
  box.value = target.text;
  editingFormat = parseComposerEntities(target.entities);
  composerBefore = box.value;
  renderComposerMirror();
  box.focus();
  box.style.height = 'auto';
  box.style.height = Math.min(box.scrollHeight, 160) + 'px';
  $('#edit-bar').hidden = false;
  $('#edit-text').textContent = t('Editing message · Enter to save, Esc to cancel');
  updateComposerCount();
}

function cancelEdit() {
  editRevision++;
  state.editing = null;
  const composer = $('#composer');
  composer.value = '';
  editingFormat = [];
  composerBefore = '';
  renderComposerMirror();
  composer.style.height = 'auto';
  // The cancel control disappears. Hand focus back before hiding it.
  if (document.activeElement === $('#edit-cancel')) composer.focus({ preventScroll: true });
  $('#edit-bar').hidden = true;
  updateComposerCount();
}

async function saveEdit() {
  const box = $('#composer');
  const raw = box.value;
  const text = raw.trim();
  const id = state.editing;
  const peer = state.active;
  const load = state.chatLoad;
  const account = signedInAccount(), scope = chatMenuScope();
  const revision = editRevision;
  const operation = JSON.stringify([account, scope, peer, id]);
  // An empty composer means "remove the caption" when the message being edited
  // carries media: the caption is that message's text, and removing it is a real
  // edit. On a message with no media an empty edit would leave nothing behind,
  // so it is refused here as well as in the core.
  const target = state.messages.find(m => m.msg_id === id && m.peer_key === peer);
  const clearing = text === '' && !!target && !!target.media_kind;
  const current = () => revision === editRevision && state.active === peer && state.chatLoad === load && !accountView.changing &&
    account === signedInAccount() && scope === chatMenuScope() && state.editing === id && box.value.trim() === text;
  if ((!text && !clearing) || !id || !peer || !account || !current() || pendingEdits.has(operation)) return;
  if (messageTextUnits(text) > MESSAGE_UNIT_LIMIT) { toast(t('Message is too long'), true); return; }
  pendingEdits.add(operation);
  try {
    const data = await api('/api/edit', { method: 'POST', body: JSON.stringify({ peer, id, text, entities: entitiesForOutgoing(editingFormat, raw, text) }) });
    if (!current()) return;
    const previous = state.messages.find(m => m.msg_id === id && m.peer_key === peer);
    const edited = data?.message;
    if (!previous || previous.deleted || !edited || edited.deleted || edited.peer_key !== peer ||
        edited.msg_id !== id || !edited.out || edited.text !== text || (edited.edit_ts || 0) < (previous.edit_ts || 0)) {
      toast(t('Could not confirm the result. Check the chat before trying again.'), true);
      return;
    }
    state.messages = state.messages.map(m => m === previous ? edited : m);
    cancelEdit();
    replaceRow(edited, previous);
    toast(t('Edited'));
  } catch (err) {
    // A clear that Telegram refuses says so in its own words rather than reading
    // as a generic failure: the caption is still there either way, and that is
    // the thing the reader needs to know.
    if (current()) toast(clearing ? `${t('This caption could not be cleared')} · ${err.message}` : err.message, true);
  } finally {
    pendingEdits.delete(operation);
  }
}

async function deleteMessage(msgID, forEveryone = true) {
  const target = state.messages.find((x) => x.msg_id === msgID);
  const peer = state.active;
  if (!target || !peer) return;
  // Bind the request and its completion to the view it started in: a delayed
  // answer after a chat switch or an account change must not filter another
  // chat's message with the same id or toast in the wrong account.
  const load = state.chatLoad, scope = chatMenuScope(), account = signedInAccount();
  const current = () => state.active === peer && state.chatLoad === load && chatMenuScope() === scope &&
    signedInAccount() === account && !accountView.changing;
  // A stand-in can only be removed here: Telegram has no id to delete yet, and
  // the core keeps the removal so the message does not come back when the copy
  // arrives. Asking "for everyone" of it would be a promise nothing can keep.
  const local = isStandInID(msgID);
  const question = local
    ? t('Remove this message from this device? It stays on your other devices.')
    : t(forEveryone ? 'Delete this message for everyone?' : 'Delete this message for you only?');
  if (!confirm(question) || !current()) return;
  try {
    await api('/api/delete', { method: 'POST', body: JSON.stringify({ peer, ids: [msgID], revoke: forEveryone }) });
    if (!current()) return;
    state.messages = state.messages.filter((x) => x.msg_id !== msgID);
    renderMessages();
    toast(t(local ? 'Removed from this device' : 'Deleted'));
  } catch (err) {
    if (current()) toast(err.message, true);
  }
}

// hideMessage keeps one message out of sight on this device, or puts it back.
// Nothing leaves the machine: the core marks the row, so the next page of the
// same message carries the mark and the choice survives a refresh. The row
// leaves the list here only because the list is what the reader sees; the
// message itself is still in state.messages, which is what lets Show hidden
// messages bring it back without another request to Telegram.
async function hideMessage(message, hidden) {
  const peer = message?.peer_key;
  if (!peer || !message.msg_id) return;
  const load = state.chatLoad, scope = chatMenuScope(), account = signedInAccount();
  const current = () => state.active === peer && state.chatLoad === load && chatMenuScope() === scope &&
    signedInAccount() === account && !accountView.changing;
  try {
    const res = await api('/api/message/hide', {
      method: 'POST', body: JSON.stringify({ peer, id: message.msg_id, hidden }),
    });
    if (!current()) return;
    message.hidden = hidden;
    state.hiddenCount = Number(res?.hidden_count) || 0;
    // A quote prints the first line of the message it quotes, so the answer
    // kept for this one goes when the message does, and a later answer for it
    // is refused until it is shown again. Without both, the words stay on
    // screen in every reply that quotes it.
    const scopeKey = replyScope(peer);
    const hiddenSet = new Set(state.hiddenIDs?.[scopeKey] || []);
    if (hidden) hiddenSet.add(message.msg_id);
    else hiddenSet.delete(message.msg_id);
    state.hiddenIDs = { ...(state.hiddenIDs || {}), [scopeKey]: hiddenSet };
    if (hidden) {
      const bucket = state.replies?.[scopeKey];
      if (bucket && bucket[message.msg_id]) {
        const next = { ...bucket };
        delete next[message.msg_id];
        state.replies = { ...state.replies, [scopeKey]: next };
      }
    }
    if (hidden && !showHidden(peer)) state.messages = state.messages.filter((m) => m !== message);
    renderMessages();
    toast(t(hidden ? 'Hidden on this device' : 'Shown again'));
  } catch (err) {
    if (current()) toast(err.message, true);
  }
}

// ---------- the message list ----------
//
// A chat is the one list that grows without limit: tens of thousands of
// messages, and every one of them used to be rebuilt from scratch on the next
// older page and on every message that arrived. Two things stop that from
// costing more as the chat gets longer:
//
//   * a page of older messages is inserted above what is on screen and a new
//     message is inserted at the bottom, so neither rebuilds the rest;
//   * the window holds at most MESSAGE_DOM_CAP bubbles. Rows it drops stay in
//     state.messages and come back from memory when the reader scrolls up, so
//     nothing is lost and nothing is fetched twice.
//
// state.msgCtx carries what the next bubble's markup depends on, so one
// message can be drawn on its own without replaying the list.
// A full rebuild draws every row in the window, so the window is what a person
// in a big chat pays for: at the bottom of a chat with 10,000 messages loaded,
// 250 rows rebuilds in 40-47 ms of script against 68-75 ms at 400, and loading
// those pages takes 16.8 s against 19.4 s. Rows outside the window are still in
// state.messages and come back from memory when the reader scrolls up, so the
// cap decides what is kept in the DOM, not what is kept at all.
const MESSAGE_DOM_CAP = 250;
const MESSAGE_PAGE = 50;

// The floor alone cannot mark an outgoing-only tail as unread. Use a scoped
// positive badge or an actual incoming row beyond the confirmed cursor. This
// is computed once per window, not once per row or per dialog.
function hasUnreadBoundary() {
  if (!state.readInboxKnown || !state.active) return false;
  const dialog = state.dialogs.find(d => d.peer.key === state.active)?.dialog;
  if ((dialog?.unread || 0) > 0) return true;
  // History is chronological, with local placeholders at the end. Scan only
  // the potentially unread suffix, not all 10,000 already-read rows.
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    const id = telegramCursor(m.msg_id);
    if (m.peer_key !== state.active || !id) continue;
    if (id <= state.readInbox) break;
    if (!m.out && !m.deleted) return true;
  }
  return false;
}

function newMsgCtx() {
  return { lastDay: '', lastSender: '', lastTs: 0, unreadMarked: false, unreadEligible: hasUnreadBoundary() };
}

// The divider belongs to the first message past the read floor, whichever way
// it went: his own message can be the boundary, and skipping those put the
// divider below messages that were already read. Saved Messages has no unread
// side at all, so it never gets one.
function unreadBoundary(m, ctx) {
  if (!ctx.unreadEligible || m.peer_key !== state.active || telegramCursor(m.msg_id) <= state.readInbox) return false;
  // Saved Messages is the account's own chat and has no unread side, and it is
  // recognised the same way the rest of the page recognises it: the self flag
  // or the account's own key, because a row for it can arrive without the flag.
  return !(peerOf(m.peer_key)?.self === true || m.peer_key === savedMessagesKey());
}

// stepCtx is the bookkeeping messageMarkup does, without the markup.
function stepCtx(ctx, m) {
  if (unreadBoundary(m, ctx)) ctx.unreadMarked = true;
  const day = dayOf(m.ts);
  if (day !== ctx.lastDay) {
    ctx.lastDay = day;
    ctx.lastSender = '';
  }
  ctx.lastSender = m.sender_key;
  ctx.lastTs = m.ts;
}

// ctxBefore is the context the message at idx is drawn in.
function ctxBefore(idx) {
  const ctx = newMsgCtx();
  for (let i = 0; i < idx && i < state.messages.length; i++) stepCtx(ctx, state.messages[i]);
  return ctx;
}

const pendingInlineActions = new Set();
const inlineFocusViews = new WeakMap();

function inlineButtonAccount() {
  const account = signedInAccount();
  return account && !accountView.changing ? JSON.stringify([account, accountView.snapshot?.scope || '']) : '';
}

function inlineButtonKey(account, peer, id, row, col, proof) {
  return JSON.stringify([account, peer, id, row, col, proof]);
}

function inlineButtonRows(m) {
  if (!m || state.searchTarget || m.deleted || m.ttl || m.pending || m.failed || !m.inline_buttons) return [];
  let rows;
  try { rows = JSON.parse(m.inline_buttons); } catch (_) { return []; }
  return Array.isArray(rows) ? rows.slice(0, 24).filter(Array.isArray).map(row => row.slice(0, 24)) : [];
}

// A bot button opens in the system browser, the same handoff a link in the
// message text already takes, so the scheme is the only rule. The core applies
// it too, and the shell checks it again before the OS sees the URL.
function supportedInlineURL(url) {
  return typeof url === 'string' && /^https?:\/\/[^\s]+$/i.test(url.trim());
}

function inlineCallbackIdentity(b) {
  const row = b.row ?? 0, col = b.col ?? 0;
  if (!/^[a-f0-9]{64}$/.test(b.proof || '') || !Number.isInteger(row)
      || row < 0 || row >= 24 || !Number.isInteger(col) || col < 0 || col >= 24) return null;
  return { row, col, proof: b.proof };
}

function inlineKeyboardHTML(m) {
  let waiting = false;
  const account = inlineButtonAccount();
  const html = inlineButtonRows(m).map((row) => {
    const buttons = row.map((b) => {
      if (!b || typeof b.text !== 'string' || !b.text.trim()) return '';
      const label = `<bdi class="inline-key-label">${esc(b.text)}</bdi>`;
      if (supportedInlineURL(b.url)) {
        const indicator = '<svg class="inline-key-link" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 11l6-6M6 5h5v5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        return `<button type="button" class="inline-key" data-inline-url="${esc(b.url)}">${label}${indicator}</button>`;
      }
      const action = inlineCallbackIdentity(b);
      if (!action) return '';
      const busy = pendingInlineActions.has(inlineButtonKey(account, m.peer_key, m.msg_id, action.row, action.col, action.proof));
      waiting ||= busy;
      return `<button type="button" class="inline-key" data-inline-row="${action.row}" data-inline-col="${action.col}"
        data-inline-proof="${esc(action.proof)}"${busy ? ' aria-busy="true" aria-disabled="true"' : ''}>${label}</button>`;
    }).join('');
    return buttons ? `<div class="inline-key-row">${buttons}</div>` : '';
  }).join('');
  return html ? `<div class="inline-keyboard" role="group" aria-label="${esc(t('Message buttons'))}">${html}
    <span class="inline-key-status" role="status"${waiting ? '' : ' hidden'}>${esc(t('Waiting for the bot…'))}</span></div>` : '';
}

function inlineButtonFocusIdentity(button) {
  const { inlineUrl, inlineProof, inlineRow, inlineCol } = button.dataset;
  const label = $('.inline-key-label', button)?.textContent;
  if (inlineUrl) {
    // Two link controls may show the same name and destination. Keep the
    // original visible slot as well, rather than moving to its first copy.
    const row = button.parentElement;
    return JSON.stringify([inlineUrl, label, [...row.parentElement.children].indexOf(row), [...row.children].indexOf(button)]);
  }
  return JSON.stringify([inlineProof, inlineRow, inlineCol, label]);
}

function inlineFocusCurrent(target) {
  return target && target.account && target.account === inlineButtonAccount() && target.peer === state.active &&
    target.load === state.chatLoad && !state.searchTarget && !state.selectMode;
}

function captureInlineFocus(box) {
  const button = document.activeElement;
  const view = inlineFocusViews.get(button);
  if (!inlineFocusCurrent(view) || !box.contains(button)) return null;
  return { ...view, button, identity: inlineButtonFocusIdentity(button) };
}

function restoreInlineFocus(box, target) {
  if (!inlineFocusCurrent(target) || target.button.isConnected || document.activeElement !== document.body) return false;
  const row = $(`.msg[data-id="${CSS.escape(target.id)}"]`, box);
  const exact = row && $$('.inline-key', row).find(button => inlineButtonFocusIdentity(button) === target.identity);
  if (!exact && row) row.tabIndex = -1;
  (exact || row || box).focus({ preventScroll: true });
  return true;
}

function setInlineButtonWaiting(btn, waiting) {
  if (waiting) {
    btn.setAttribute('aria-busy', 'true');
    btn.setAttribute('aria-disabled', 'true');
  } else {
    btn.removeAttribute('aria-busy');
    btn.removeAttribute('aria-disabled');
  }
  const keyboard = btn.closest('.inline-keyboard');
  const status = keyboard?.querySelector('.inline-key-status');
  if (status) status.hidden = !keyboard.querySelector('.inline-key[aria-busy="true"]');
}

async function activateInlineButton(btn) {
  if (btn.disabled || btn.getAttribute('aria-disabled') === 'true' || state.searchTarget || state.selectMode || !state.active) return;
  const row = btn.closest('.msg');
  if (!row || !row.isConnected) return;
  const id = Number(row.dataset.id);
  const peer = state.active;
  const load = state.chatLoad;
  const account = inlineButtonAccount();
  if (!account || !Number.isSafeInteger(id) || id <= 0) return;
  const sameChat = () => inlineButtonAccount() === account && state.active === peer;
  const message = () => state.messages.find((m) => m.peer_key === peer && m.msg_id === id);
  const url = btn.dataset.inlineUrl;
  const action = inlineCallbackIdentity({
    row: Number(btn.dataset.inlineRow), col: Number(btn.dataset.inlineCol), proof: btn.dataset.inlineProof,
  });
  const exactButton = () => inlineButtonRows(message()).some(r => r.some((b) => {
    if (!b || typeof b.text !== 'string' || !b.text.trim()) return false;
    if (url) return supportedInlineURL(url) && b.url === url;
    const a = inlineCallbackIdentity(b);
    return action && a && a.proof === action.proof && a.row === action.row && a.col === action.col && !supportedInlineURL(b.url);
  }));
  const current = () => sameChat() && state.chatLoad === load && !state.selectMode &&
    $('#app').classList.contains('reading') && exactButton();
  if (!current()) return;
  if (url) { await openLink(url, btn); return; }
  if (!action) return;
  // Keep the operation busy across message redraws and reopening this same
  // chat. Its eventual answer still belongs only to the original view.
  const key = inlineButtonKey(account, peer, id, action.row, action.col, action.proof);
  if (pendingInlineActions.has(key)) return;
  pendingInlineActions.add(key);
  setInlineButtonWaiting(btn, true);
  try {
    const result = await api('/api/bot-button', { method: 'POST', body: JSON.stringify({ peer, msg_id: id, ...action }) });
    // Telegram says whether this answer was meant as a dialog, and that flag
    // decides on its own: an alert with an empty body still opens the box
    // rather than being dropped, because a lost alert is worse than a bare one.
    if (current() && result?.alert) showAlert(typeof result.message === 'string' ? result.message : '');
    else if (current() && typeof result?.message === 'string' && result.message) toast(result.message);
  } catch (err) {
    if (current()) toast(err.message || t('The bot did not answer.'), true);
  } finally {
    pendingInlineActions.delete(key);
    if (sameChat()) {
      const liveRow = $('#messages').querySelector(`.msg[data-id="${id}"]`);
      if (liveRow) for (const button of $$('.inline-key[data-inline-proof]', liveRow)) {
        if (button.dataset.inlineProof === action.proof && Number(button.dataset.inlineRow) === action.row &&
            Number(button.dataset.inlineCol) === action.col) setInlineButtonWaiting(button, false);
      }
    }
  }
}

/* Telegram posts an album as several messages sharing one grouped id. Reading
   that id is what makes an album look like one post rather than a stack of
   unrelated photos, each with its own timestamp. Members are consecutive, so
   walking outwards from this message finds the run it belongs to. */
function albumInfo(m) {
  const gid = Number(mediaInfoOf(m).grouped_id) || 0;
  if (!gid) return null;
  const list = state.messages;
  const at = list.findIndex((x) => x.msg_id === m.msg_id && x.peer_key === m.peer_key);
  if (at < 0) return null;
  let start = at;
  while (start > 0 && (Number(mediaInfoOf(list[start - 1]).grouped_id) || 0) === gid) start--;
  let end = at;
  while (end + 1 < list.length && (Number(mediaInfoOf(list[end + 1]).grouped_id) || 0) === gid) end++;
  const members = list.slice(start, end + 1);
  // A mixed album must not be labelled as photos it does not contain.
  const allPhotos = members.every((x) => x.media_kind === 'photo');
  return { gid, first: start === at, last: end === at, count: members.length, allPhotos };
}

// A forwarded message says where it came from, separately from what it says:
// the header is its own line, never part of the text, the links or the sender.
function forwardOriginHTML(m) {
  const name = typeof m.forward_name === 'string' ? m.forward_name.trim() : '';
  if (!name && !m.forward_key && !m.forwarded) return '';
  // The cache names an unnamed user "User <id>"; that placeholder is not a
  // source a person would recognise, so it is not shown as one.
  const user = /^user:([0-9]+)$/.exec(m.forward_key || '');
  let source = name;
  if (user && name === 'User ' + user[1]) source = '';
  if (user && isDeletedPeer(state.peers[m.forward_key])) source = t('Deleted Account');
  const label = source
    ? `${esc(t('Forwarded from'))} <bdi dir="auto">${esc(source)}</bdi>`
    : esc(t('Forwarded message'));
  return `<div class="forward-origin">${label}</div>`;
}

// The message's own controls, drawn in the app's one icon grammar: a 24-box,
// round caps and joins, nothing filled except the ellipsis, which is a row of
// dots by definition. Before this the row was font glyphs - a smiley, a ballot
// box, two arrows - so six buttons were six drawings in six weights.
const msgActionIcons = {
  react: '<circle cx="12" cy="12" r="8.1"/><path d="M9.1 10h.01M14.9 10h.01" stroke-width="2.2"/><path d="M8.7 13.9a4.1 4.1 0 0 0 6.6 0"/>',
  reply: '<path d="m9.4 6.6-5.2 5.4 5.2 5.4"/><path d="M4.2 12h9.6A6.2 6.2 0 0 0 20 5.8V5"/>',
  forward: '<path d="m14.6 6.6 5.2 5.4-5.2 5.4"/><path d="M19.8 12h-9.6A6.2 6.2 0 0 1 4 5.8V5"/>',
  copy: '<rect x="8.6" y="8.6" width="11.4" height="11.4" rx="2.8"/><path d="M15.6 8.6V6.8A2.8 2.8 0 0 0 12.8 4H6.8A2.8 2.8 0 0 0 4 6.8v6a2.8 2.8 0 0 0 2.8 2.8h1.8"/>',
  more: '<circle cx="6.2" cy="12" r="1.45" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.45" fill="currentColor" stroke="none"/><circle cx="17.8" cy="12" r="1.45" fill="currentColor" stroke="none"/>',
  menu: '<circle cx="6.2" cy="12" r="1.45" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.45" fill="currentColor" stroke="none"/><circle cx="17.8" cy="12" r="1.45" fill="currentColor" stroke="none"/>',
  select: '<rect x="4" y="4" width="16" height="16" rx="4.2"/><path d="m8.4 12.2 2.6 2.6 4.6-5.2"/>',
  edit: '<path d="M5 19h3.3l9.2-9.2a2.4 2.4 0 0 0-3.3-3.3L5 15.7z"/><path d="m13.3 7.4 3.3 3.3"/>',
  delete: '<path d="M4.6 7h14.8"/><path d="M9.6 7V5.4A1.4 1.4 0 0 1 11 4h2a1.4 1.4 0 0 1 1.4 1.4V7"/><path d="m6.4 7 .9 11.1A1.9 1.9 0 0 0 9.2 20h5.6a1.9 1.9 0 0 0 1.9-1.9L17.6 7"/><path d="M10.4 11v5M13.6 11v5"/>',
};

// One button of the message's control. The label is both the tooltip and the
// accessible name: an icon alone does not say what it does.
function msgActionButton(act, label, extra = '') {
  return `<button type="button" data-act="${act}" title="${esc(t(label))}" aria-label="${esc(t(label))}"${extra}>` +
    `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${msgActionIcons[act] || ''}</svg></button>`;
}

function messageMarkup(m, ctx) {
  let html = '';
  if (unreadBoundary(m, ctx) && !ctx.unreadMarked) {
    html += `<div class="divider unread"><span>${t('Unread messages')}</span></div>`;
    ctx.unreadMarked = true;
  }
  const day = dayOf(m.ts);
  if (day !== ctx.lastDay) {
    html += `<div class="divider"><span>${esc(day)}</span></div>`;
    ctx.lastDay = day;
    ctx.lastSender = '';
  }
  if (m.media_kind === 'service') {
    html += `<div class="msg service" data-id="${m.msg_id}">${serviceLineHTML(m)}</div>`;
    // A line of centred text ends a run: the next message draws its avatar.
    ctx.lastSender = '';
    ctx.lastTs = m.ts;
    return html;
  }
  const grouped = m.sender_key === ctx.lastSender && (m.ts - ctx.lastTs) < 300;
  const video = m.media_kind === 'video' || m.media_kind === 'round';
  // A link preview is part of a text message, not a media message: it keeps the
  // bubble, the actions and the keyboard the message arrived with.
  const media = Boolean(m.media_kind) && m.media_kind !== 'page';
  const keyboard = inlineKeyboardHTML(m);
  const album = albumInfo(m);
  {
    const peer = peerOf(m.peer_key);
    const isGroup = peer && peer.kind !== 'user';
    const sender = m.out ? null : peerOf(m.sender_key);
    const senderName = isGroup ? peerTitle(sender) : '';
    const selected = state.selectMode && selectableMessage(m) && state.selection.has(m.msg_id);
    html += `<div class="msg${selected ? ' selected' : ''}${m.hidden ? ' hidden-here' : ''}${m.msg_id === state.searchTarget ? ' linked' : ''}${m.out ? ' out' : ''}${grouped ? ' grouped' : ''}${album ? ' album' : ''}${album && album.first ? ' album-first' : ''}${album && album.last ? ' album-last' : ''}${m.pending ? ' pending' : ''}${m.failed ? ' failed' : ''}" data-id="${m.msg_id}">
      ${selectionCheckHTML(m)}
      ${!m.out && !grouped ? avatarHTML(m.sender_key || m.peer_key, senderName || peerTitle(peer)) : (!m.out ? '<div style="width:30px"></div>' : '')}
      <div class="bubble${media ? ' media' : ''}${video ? ' video-message' : ''}">
        ${senderName && !grouped ? `<span class="sender">${esc(senderName)}</span>` : ''}
        ${m.hidden ? `<span class="hidden-here-label">${esc(t('Hidden on this device'))}</span>` : ''}
        ${forwardOriginHTML(m)}
        ${quoteHTML(m)}
        ${bubbleContent(m)}
        ${album && album.last && album.count > 1 ? `<span class="album-count">${esc(t(album.allPhotos ? '{count} photos' : '{count} in this album').replace('{count}', album.count))}</span>` : ''}
        ${m.failed ? `<button class="retry" data-act="retry">${esc(t('Not sent. Retry'))}</button>` : ''}
        ${reactionsHTML(m)}
        ${keyboard ? bubbleTime(m) : ''}
        ${inlineKeyboardHTML(m)}
        ${media ? '' : `<div class="msg-actions" role="group" aria-label="${esc(t('Message actions'))}">
          ${msgActionButton('react', 'Add a reaction')}
          ${msgActionButton('reply', 'Reply')}
          ${msgActionButton('forward', 'Forward')}
          ${m.text && m.noforwards !== 'protected' ? msgActionButton('copy', 'Copy text') : ''}
          <span class="msg-act-sep" aria-hidden="true"></span>
          ${msgActionButton('menu', 'Message actions', ' aria-haspopup="menu" aria-controls="message-menu" aria-expanded="false"')}
        </div>`}
      </div>
      ${media ? `<button type="button" class="msg-more" data-act="menu" title="${esc(t('Message actions'))}" aria-label="${esc(t('Message actions'))}" aria-haspopup="menu" aria-controls="message-menu" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${msgActionIcons.more}</svg></button>` : ''}
    </div>`;
    ctx.lastSender = m.sender_key;
    ctx.lastTs = m.ts;
  }
  return html;
}

// nodesFromHTML turns markup into nodes with their pictures and avatars
// already being filled in, so a page only costs the rows it adds.
function nodesFromHTML(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  // Incremental inserts and replacements do not go through renderSelection.
  // Synchronize before connecting new bubbles so their normal controls can't focus.
  if (state.selectMode) $$('.msg', tpl.content).forEach(syncSelectionRow);
  hydrateAvatars(tpl.content);
  hydrateImages(tpl.content);
  return tpl.content;
}

// messageBox makes sure the box has its loading marker and no placeholder.
function messageBox() {
  const box = $('#messages');
  const empty = box.querySelector('.hit-empty');
  if (empty) empty.remove();
  if (!$('#load-more', box)) {
    box.insertAdjacentHTML('afterbegin', olderHistoryControls());
  }
  return box;
}

function olderHistoryControls() {
  return `<div class="load-more" id="load-more" hidden>Loading older messages…</div>
    <button type="button" class="btn-ghost" id="history-older" hidden>${esc(t('Load older messages'))}</button>`;
}

function paintOlderHistoryControl() {
  const more = $('#history-older');
  if (!more) return;
  more.hidden = !(state.historyBefore > 0 && state.hasMore && !state.searchTarget);
  more.setAttribute('aria-disabled', String(state.loadingOlder));
}

function wireHistoryCursor(data, before = 0) {
  const value = data.next_before;
  return !data.refresh_failed && Number.isSafeInteger(value) && value >= 0 &&
    (before === 0 || value < before) ? value : null;
}

function historyPageURL(peer, before) {
  const params = new URLSearchParams({ peer, before: String(before), limit: '50' });
  if (channelJoinCurrent(channelJoin) && channelJoin.peer === peer && !channelJoin.joined) {
    params.set('verify_access', '1');
  }
  return '/api/messages?' + params;
}

function visibleMessageAnchors(box) {
  const anchors = [];
  const top = box.getBoundingClientRect().top;
  const bottom = top + box.clientHeight;
  for (const row of box.querySelectorAll('.msg')) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= bottom) break;
    if (rect.bottom > top) anchors.push({ id: row.dataset.id, top: rect.top });
  }
  return anchors;
}

function restoreMessageAnchor(box, anchors) {
  for (const anchor of anchors) {
    const row = box.querySelector(`.msg[data-id="${CSS.escape(anchor.id)}"]`);
    if (!row) continue;
    box.scrollTop += row.getBoundingClientRect().top - anchor.top;
    break;
  }
}

// renderMessages redraws the window. forceFrom puts the window somewhere
// specific, which is how a jump to an old message lands on it.
function renderMessages(forceFrom) {
  const box = $('#messages');
  const focusedInline = captureInlineFocus(box);
  const reselect = state.selectMode && document.activeElement?.matches('#messages .select-check');
  const focusedDownload = !state.selectMode && document.activeElement?.matches('#messages [data-video-save]')
    ? document.activeElement.dataset : null;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const wasScroll = box.scrollTop;
  // An edit or deletion can change the height of rows above the reader.
  // Keep a visible message in place, not its old absolute scroll coordinate.
  const anchors = !atBottom && !state.pinBottom && typeof forceFrom !== 'number'
    ? visibleMessageAnchors(box) : [];
  const len = state.messages.length;
  let from;
  let to;
  if (typeof forceFrom === 'number') {
    from = Math.max(0, Math.min(forceFrom, len));
    to = Math.min(len, from + MESSAGE_DOM_CAP);
  } else if (atBottom || state.pinBottom) {
    to = len;
    from = Math.max(0, len - MESSAGE_DOM_CAP);
  } else {
    // Reading history: keep the window where the reader has it, clamped.
    from = Math.min(state.memFrom, Math.max(0, len - MESSAGE_DOM_CAP));
    to = Math.min(len, Math.max(from + 1, Math.min(state.memTo || len, from + MESSAGE_DOM_CAP)));
  }
  const ctx = ctxBefore(from);
  let html = '';
  for (let i = from; i < to; i++) html += messageMarkup(state.messages[i], ctx);
  state.msgCtx = ctx;
  state.memFrom = from;
  state.memTo = to;
  if (!len) {
    // The bot link panel coexists with these states (#61), so it does not
    // suppress them; the Start card still wins when the bot is new.
    // An empty chat is a state, not an instruction. Loading while the first page
    // is in flight, a plain "no messages here" when Telegram answered and the
    // chat is genuinely empty, and a failure that says what went wrong and
    // offers a retry. A bot link panel takes precedence over all three.
    const failed = state.chatEmpty === 'failed';
    const message = failed
      ? chatHistoryFailure()
      : state.historyBefore > 0 ? t('No messages in this part of the history.')
        : state.chatEmpty === 'empty' ? t('No messages here yet.') : t('Loading…');
    // The reason is a sentence the reader can see, not a tooltip: a failure that
    // only explains itself on hover explains itself to nobody.
    const detail = failed && state.chatDetail
      ? `<span class="hit-empty-detail">${esc(state.chatDetail)}</span>` : '';
    const kind = failed ? 'failed' : state.chatEmpty === 'empty' ? 'empty' : 'loading';
    html = botIntroMarkup() || `<div class="hit-empty hit-empty-${kind}" role="status">${esc(message)}${detail}${failed ? ` <button type="button" class="btn-ghost" id="chat-retry">${esc(t('Try again'))}</button>` : ''}</div>`;
  }
  box.innerHTML = olderHistoryControls() + html;
  paintOlderHistoryControl();
  hydrateAvatars(box);
  hydrateImages(box);
  if (atBottom || state.pinBottom) {
    box.scrollTop = box.scrollHeight;
    state.pinBottom = false;
  } else {
    box.scrollTop = wasScroll;
    restoreMessageAnchor(box, anchors);
  }
  if (state.selectMode) {
    // Prune messages that disappeared in a refresh/deletion. Restoring focus
    // without scrolling keeps the keyboard reader anchored near the old row.
    const selectable = new Set(state.messages.filter(selectableMessage).map(m => m.msg_id));
    for (const id of state.selection) if (!selectable.has(id)) state.selection.delete(id);
    renderSelection();
    if (reselect) ($('#messages .select-check[tabindex="0"]') || box).focus({ preventScroll: true });
  } else if (!restoreInlineFocus(box, focusedInline) && focusedDownload?.peer === state.active) {
    const next = $$('.video-download', box).find((b) =>
      b.dataset.peer === focusedDownload.peer && b.dataset.msgId === focusedDownload.msgId);
    next?.focus({ preventScroll: true });
  }
  // The banner shows what the chat pins, so it is redrawn with the window it
  // refers to rather than kept as its own piece of state.
  renderPinnedBar();
  // A window that opened on a failure screen has no list to measure, so the way
  // out is decided here as well as on scroll.
  paintJumpVisibility();
  // The waves that are not known yet are asked for after the paint, never before.
  queueVoiceWaves();
}

// appendDOM adds messages to the bottom and leaves everything above untouched.
// It does nothing when the window is not at the newest message: those are added
// when the reader comes back down.
function appendDOM(msgs) {
  // msgs are already the last messages in state.messages; the window has to
  // reach the one just before them, or they belong to rows it has dropped.
  if (!msgs.length || state.memTo < state.messages.length - msgs.length) return false;
  const box = messageBox();
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  const ctx = state.msgCtx || newMsgCtx();
  ctx.unreadEligible = hasUnreadBoundary();
  let html = '';
  for (const m of msgs) html += messageMarkup(m, ctx);
  state.msgCtx = ctx;
  box.appendChild(nodesFromHTML(html));
  state.memTo = state.messages.length;
  // Only trim while the reader is at the bottom: dropping rows above them
  // would move what they are reading.
  if (atBottom) trimTop(box);
  return true;
}

// trimTop bounds the window from above.
function trimTop(box) {
  const extra = box.querySelectorAll('.msg').length - MESSAGE_DOM_CAP;
  if (extra <= 0) return;
  let left = extra;
  let node = box.firstElementChild;
  while (node && left > 0) {
    const next = node.nextElementSibling;
    if (node.id !== 'load-more' && node.id !== 'history-older') {
      if (node.classList.contains('msg')) left--;
      node.remove();
    }
    node = next;
  }
  state.memFrom = Math.min(state.messages.length, state.memFrom + extra);
}

// trimBottom bounds the window from below, which is what keeps the row count
// flat while the reader scrolls back: the rows below the viewport come back out
// of memory when they scroll down again.
function trimBottom(box) {
  const extra = box.querySelectorAll('.msg').length - MESSAGE_DOM_CAP;
  if (extra <= 0) return;
  let left = extra;
  let node = box.lastElementChild;
  while (node && left > 0) {
    const prev = node.previousElementSibling;
    if (node.classList.contains('msg')) left--;
    node.remove();
    node = prev;
  }
  // A day divider with nothing under it is not part of anything any more.
  let tail = box.lastElementChild;
  while (tail && tail.classList.contains('divider')) {
    const prev = tail.previousElementSibling;
    tail.remove();
    tail = prev;
  }
  state.memTo = Math.max(state.memFrom, state.memTo - extra);
  state.msgCtx = ctxBefore(state.memTo);
}

// appendWindow draws state.messages[from, to) at the bottom, from memory, when
// the reader scrolls back down into rows the window had dropped.
function appendWindow(from, to) {
  if (from >= to) return;
  const box = messageBox();
  const ctx = state.msgCtx || ctxBefore(from);
  ctx.unreadEligible = hasUnreadBoundary();
  let html = '';
  for (let i = from; i < to; i++) html += messageMarkup(state.messages[i], ctx);
  state.msgCtx = ctx;
  state.memTo = to;
  box.appendChild(nodesFromHTML(html));
  trimTop(box);
}

// prependWindow draws state.messages[from, to) above the window. The bubble
// that was on top is drawn again with them, because its day divider, its
// avatar and its grouping depend on what now sits above it.
function prependWindow(from, to) {
  const box = messageBox();
  const ctx = ctxBefore(from);
  let html = '';
  for (let i = from; i < to; i++) html += messageMarkup(state.messages[i], ctx);
  const oldHead = to < state.messages.length ? state.messages[to] : null;
  if (oldHead) html += messageMarkup(oldHead, ctx);
  const head = box.querySelector('.msg');
  // The insertion point can be offscreen and regrouping changes its
  // bottom margin. Keep a visible bubble steady across the whole update.
  const anchors = visibleMessageAnchors(box);
  if (head) {
    const above = head.previousElementSibling;
    if (above && above.classList.contains('divider')) above.remove();
  }
  const marker = $('#history-older', box) || $('#load-more', box);
  const at = head || (marker ? marker.nextSibling : box.firstChild);
  box.insertBefore(nodesFromHTML(html), at);
  if (head) head.remove();
  state.memFrom = from;
  if (!head) {
    // A placeholder-only page can leave no old DOM window to extend.
    state.memTo = to + (oldHead ? 1 : 0);
    state.msgCtx = ctx;
  }
  trimBottom(box);
  paintOlderHistoryControl();
  restoreMessageAnchor(box, anchors);
}

// If the date, sender, ordering key and unread contribution are unchanged,
// the edited row cannot affect adjoining groups/dividers. Keep all other
// bubbles attached, including any video/audio and their current focus.
function canReplaceMessageRow(previous, msg) {
  return previous && previous.peer_key === state.active && previous.peer_key === msg.peer_key &&
    previous.msg_id === msg.msg_id && previous.sender_key === msg.sender_key &&
    previous.ts === msg.ts && !!previous.out === !!msg.out;
}

function replaceStableMessageRow(box, idx, msg, previous) {
  const rowFor = id => $(`.msg[data-id="${CSS.escape(String(id))}"]`, box);
  const row = rowFor(msg.msg_id);
  const focus = document.activeElement;
  const wasFocused = row?.contains(focus);
  const focusedInline = wasFocused && captureInlineFocus(box);
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  if (row) {
    // Keep the existing dividers, but never transplant a player from the old
    // bubble, whose attachment may have been replaced even at the same ID.
    const revised = $('.msg', nodesFromHTML(messageMarkup(msg, ctxBefore(idx))));
    if (!revised) { renderMessages(); return; }
    row.replaceWith(revised);
    if (wasFocused && !restoreInlineFocus(box, focusedInline)) {
      const check = focus.matches('.select-check') && $('.select-check', revised);
      revised.tabIndex = -1;
      (check || revised).focus({ preventScroll: true });
    }
  }
  if (state.selectMode && !selectableMessage(msg) && state.selection.delete(msg.msg_id)) renderSelection();
  const text = quoteText(msg);
  if (text !== quoteText(previous)) {
    // A reply is the only other rendered bubble whose content depends on
    // this message. Update its preview without replacing the reply's DOM.
    for (let i = state.memFrom; i < state.memTo; i++) {
      const reply = state.messages[i];
      if (reply?.reply_to !== msg.msg_id) continue;
      const replyRow = rowFor(reply.msg_id);
      const preview = replyRow && $('.quote > .quote-text', replyRow);
      if (preview) preview.textContent = text;
    }
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}

function replaceRow(msg, previous) {
  replaceRowNodes(msg, previous);
  // The opener lives in this row, so this is the moment it can be lost.
  playerOpenerCheck();
}

function replaceRowNodes(msg, previous) {
  const idx = state.messages.findIndex(m => m.msg_id === msg.msg_id);
  const box = $('#messages');
  if (videoIntent?.peer === msg.peer_key && videoIntent.id === String(msg.msg_id) &&
      (!previous || previous.media_kind !== msg.media_kind || previous.media_json !== msg.media_json ||
        previous.deleted !== msg.deleted || previous.ttl !== msg.ttl)) stopVideoWait(videoIntent);
  if (idx >= 0 && canReplaceMessageRow(previous, msg)) {
    replaceStableMessageRow(box, idx, msg, previous);
    return;
  }
  // A known topology change can also move date/unread dividers for the
  // tail row. Rebuild it from the current snapshot instead of assuming one
  // adjacent divider. The old tail optimization remains for pending sends.
  if (previous) { renderMessages(); return; }
  const last = box.lastElementChild;
  if (idx < 0 || !last || !last.classList.contains('msg') || last.dataset.id !== String(msg.msg_id)) {
    renderMessages();
    return;
  }
  const ctx = ctxBefore(idx);
  const html = messageMarkup(msg, ctx);
  const above = last.previousElementSibling;
  if (above && above.classList.contains('divider')) above.remove();
  last.replaceWith(nodesFromHTML(html));
  state.msgCtx = ctx;
}

// dropLastRow removes the newest bubble, for a message the core replaced with
// the copy it sent back.
function dropLastRow(id) {
  const box = $('#messages');
  const last = box.lastElementChild;
  if (!last || !last.classList.contains('msg') || last.dataset.id !== String(id)) return false;
  const above = last.previousElementSibling;
  last.remove();
  // The divider above it is drawn again with whatever lands in its place.
  if (above && above.classList.contains('divider')) above.remove();
  return true;
}

// The jump button belongs to the list, so it sits just above whatever is
// actually below the list: a composer of any height, the join bar, the bot
// Start card, or nothing at all. A fixed offset cannot know that, so a grown
// composer covered the button and a hidden one let it float down over the bar
// underneath - which is the button the reader saw near the profile bar.
// Back to latest sits in the composer's own flow, so it no longer needs to be
// positioned over the history. What it does need is the count of what is waiting
// below it: the unread the chat row still carries for this conversation.
function paintJumpCount() {
  const count = $('#jump-count');
  if (!count) return;
  const key = state.active;
  const row = key ? document.querySelector(`#chatlist .row[data-peer="${key.replace(/"/g, '')}"]`) : null;
  const badge = row ? row.querySelector('.badge') : null;
  const text = badge ? badge.textContent.trim() : '';
  if (!text) { count.hidden = true; count.textContent = ''; return; }
  count.hidden = false;
  count.textContent = text;
}

function paintJumpOffset() {
  paintJumpCount();
}

// The bubble says one thing: the newest message is not on screen. A landing
// whose window would not open has no list to measure, and a landing always has
// messages below it, so both keep the button even when the list is short. It is
// the only way out of an unread landing now that the strip above the history is
// gone.
function jumpShouldShow() {
  const box = $('#messages');
  if (!box) return false;
  if (box.querySelector('#chat-retry')) return true;
  if (unreadJumpView && unreadJumpCurrent(unreadJumpView)) return true;
  return box.scrollHeight - box.scrollTop - box.clientHeight >= 160;
}

function paintJumpVisibility() {
  const jump = $('#jump');
  if (!jump) return;
  jump.hidden = !jumpShouldShow();
  if (!jump.hidden) paintJumpOffset();
}

function scrollToLatest() {
  const box = $('#messages');
  if (!box) return;
  // The newest message may be outside the window: put the window back on it.
  if (state.memTo < state.messages.length) {
    state.pinBottom = true;
    renderMessages(Math.max(0, state.messages.length - MESSAGE_DOM_CAP));
    return;
  }
  box.scrollTop = box.scrollHeight;
}

let linkedPostView = null;
// Opening an unread chat lands the reader on its first unread message; this
// holds that context so it can say where the reader is and leave cleanly.
let unreadJumpView = null;

function setSearchContext(id, linkedPost = null, unreadJump = null) {
  closeMessageMenu();
  closeEmoji();
  state.searchTarget = id;
  linkedPostView = linkedPost;
  unreadJumpView = unreadJump;
  // A linked post and a cached search result are windows on somebody else's
  // message: the composer, the jump button and the message actions have no
  // business there. Landing on your own first unread is not that. It is this
  // chat at a scroll position, so it keeps the composer - the same class here
  // used to take the text field away from every group and channel with unread
  // messages, which is a chat the reader could not answer until they found
  // Back to latest.
  $('#chat-pane').classList.toggle('search-context', id > 0 && !unreadJump);
  // An unread landing already says both things where they belong: the divider
  // names the line and the button above the composer carries the count and the
  // way out. A strip that repeats them was the combined bar that read as one
  // control. A search or linked-post window still says which window it is, and
  // it no longer offers a second way back from inside that strip.
  $('#search-context-label').textContent = t(unreadJump ? 'First unread message'
    : linkedPost ? 'Linked Telegram post' : 'Cached search result');
  // A cached search result keeps its way back: the bubble over the composer has
  // no business in somebody else's message, so without this the window would be
  // a dead end. A linked post gets its way back only once the post itself
  // opened - a failed private link must not offer latest history from here - and
  // an unread landing has the bubble instead of a strip at all.
  $('#search-latest').hidden = !!unreadJump || !!linkedPost;
  paintContextStrip();
  paintChannelFinalRead();
  paintJumpOffset();
}

function linkedPostCurrent(view) {
  return view === linkedPostView && !accountView.changing && signedInAccount() === view.account &&
    chatMenuScope() === view.scope && state.chatLoad === view.load && state.active === view.peer &&
    state.searchTarget === view.post;
}

function unreadJumpCurrent(view) {
  return view !== null && view === unreadJumpView && !accountView.changing &&
    signedInAccount() === view.account && chatMenuScope() === view.scope &&
    state.chatLoad === view.load && state.active === view.peer && state.searchTarget === view.post;
}

// The strip says which window the reader is in, or how a read confirmation is
// going. An unread landing is neither a window nor a second way back - the
// divider names the line and the button over the composer carries the count -
// so it has no strip until there is a read receipt to report, and then the
// strip is the only place that report appears.
function paintContextStrip() {
  const strip = $('#search-context');
  if (!strip) return;
  const landing = !!unreadJumpView && unreadJumpCurrent(unreadJumpView);
  strip.hidden = !state.searchTarget || (landing && !(unreadJumpView && unreadJumpView.finalRead));
}

function paintChannelFinalRead() {
  const button = $('#retry-channel-read');
  if (!button) return;
  const receipt = unreadJumpView && unreadJumpCurrent(unreadJumpView) ? unreadJumpView.finalRead : null;
  const pending = receipt?.status === 'pending';
  const restoreHistoryFocus = !receipt && document.activeElement === button;
  button.hidden = !receipt;
  button.setAttribute('aria-disabled', String(pending));
  if (restoreHistoryFocus) $('#messages').focus({ preventScroll: true });
  button.textContent = t('Retry read confirmation');
  const status = $('#channel-read-status');
  status.textContent = receipt ? t(pending ? 'Confirming read…' :
    receipt.status === 'failed' ? 'Could not confirm the read.' : 'Read not yet confirmed.') : '';
  paintContextStrip();
}

async function submitChannelFinalRead(view) {
  if (!view || !unreadJumpCurrent(view) || !$('#app').classList.contains('reading')) return;
  const receipt = view.finalRead;
  if (!receipt || receipt.status === 'pending') return;
  receipt.status = 'pending';
  paintChannelFinalRead();
  let failed = false;
  try {
    await api('/api/read', { method: 'POST', body: JSON.stringify({ peer: view.peer, max_id: receipt.maxID }) });
  } catch {
    failed = true;
  }
  if (!unreadJumpCurrent(view) || view.finalRead !== receipt) return;
  if (receipt.confirmed) view.finalRead = null;
  else receipt.status = failed ? 'failed' : 'awaiting';
  paintChannelFinalRead();
}

function confirmChannelFinalRead(payload, dialog) {
  const view = unreadJumpView;
  const receipt = view?.finalRead;
  const cursor = telegramCursor(payload.read_inbox);
  if (!receipt || !unreadJumpCurrent(view) || payload.peer_key !== view.peer ||
      cursor < receipt.maxID || !Number.isInteger(payload.unread) || payload.unread < 0) return;
  const hasNewer = telegramCursor(dialog.top_message) > cursor ||
    state.messages.some((m) => m.peer_key === view.peer && !m.deleted && telegramCursor(m.msg_id) > cursor);
  if (payload.unread === 0 && !hasNewer) {
    setSearchContext(0);
    return;
  }
  // This boundary was acknowledged, but newer posts remain. Unlock further
  // progress only after this visit's outstanding request has settled.
  receipt.confirmed = true;
  if (receipt.status !== 'pending') view.finalRead = null;
  paintChannelFinalRead();
}

// A chat whose boundary message turned out to be missing from the cache: the
// one retry opens it from the bottom instead of jumping into a failure again.
const unreadJumpFailed = new Set();

// The last boundary the partial reader reported, so walking down a long chat
// does not post one request per scroll tick.
let partialReadBusy = false;
let partialReadAt = 0;

function visibleUnreadIDs(box) {
  const frame = box.getBoundingClientRect();
  return Array.from(box.querySelectorAll('.msg[data-id]'), (row) => {
    const rect = row.getBoundingClientRect();
    return rect.bottom > frame.top && rect.top < frame.bottom ? telegramCursor(Number(row.dataset.id)) : 0;
  }).filter(Boolean);
}

// scanVisibleUnread is the unread-jump counterpart of the whole-chat read that
// opening a chat normally makes. While the reader is inside an unread jump,
// every incoming message that has actually been on screen moves the read
// boundary; the chat stays unread until the bottom is reached, and the badge
// counts down instead of dropping in one step.
function scanVisibleUnread() {
  if (!unreadJumpView || !unreadJumpCurrent(unreadJumpView) || partialReadBusy) return;
  if (!state.active || state.active !== unreadJumpView.peer || unreadJumpView.unresolved ||
      unreadJumpView.finalRead) return;
  const now = Date.now();
  if (now - partialReadAt < 400) return;
  const box = $('#messages');
  if (!box) return;
  const boxRect = box.getBoundingClientRect();
  let boundary = 0;
  for (const row of box.querySelectorAll('.msg[data-id]')) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom < boxRect.top || rect.top > boxRect.bottom) continue;
    const id = Number(row.dataset.id);
    if (Number.isSafeInteger(id) && id > boundary && id <= 2147483647) boundary = id;
  }
  if (!boundary) return;
  if (state.active.startsWith('channel:')) {
    const view = unreadJumpView;
    const intent = view.scrollIntent;
    view.scrollIntent = null;
    if (!intent || now > intent.until || box.scrollTop <= intent.top ||
        box.scrollTop - intent.top >= box.clientHeight) return;
    // A large jump, even if followed by a small wheel movement, must not
    // advance across the part of the window the reader skipped.
    const visible = visibleUnreadIDs(box);
    if (!view.visible?.some((id) => visible.includes(id))) return;
    view.visible = visible;
    boundary = Math.max(...visible);
  }
  const top = telegramCursor(state.dialogs.find((d) => d.peer.key === state.active)?.dialog?.top_message);
  if (top && boundary >= top) {
    if (state.active.startsWith('channel:')) {
      if (!$('#app').classList.contains('reading')) return;
      const view = unreadJumpView;
      view.finalRead = { maxID: boundary };
      void submitChannelFinalRead(view);
      return;
    }
    // The bottom of the chat is on screen: this is a whole-chat read, with
    // ConfirmReadThrough's own guards, exactly as if the chat was opened on
    // the newest message.
    unreadJumpView = null;
    $('#search-context').hidden = true;
    $('#chat-pane').classList.remove('search-context');
    state.searchTarget = 0;
    const maxID = state.messages.reduce((top2, m) => m.peer_key === state.active &&
        Number.isInteger(m.msg_id) && m.msg_id <= 2147483647 ? Math.max(top2, m.msg_id) : top2, 0);
    if (maxID) {
      api('/api/read', { method: 'POST', body: JSON.stringify({ peer: state.active, max_id: maxID }) }).catch(() => {});
    }
    return;
  }
  const floor = state.messages.reduce((low, m) => m.peer_key === state.active && !m.out &&
    Number.isInteger(m.msg_id) && m.msg_id > 0 && m.msg_id < boundary ? Math.max(low, m.msg_id) : low, 0);
  if (!floor) return;
  partialReadBusy = true;
  partialReadAt = now;
  api('/api/read-partial', { method: 'POST', body: JSON.stringify({ peer: state.active, max_id: floor }) })
    .catch(() => {})
    .finally(() => { partialReadBusy = false; });
}

function reloadCurrentHistory() {
  const view = linkedPostView;
  if (view) {
    if (linkedPostCurrent(view)) void openPeer(view.peer, view.post, { verifyAccess: view.verifyAccess });
    return;
  }
  if (state.active) void openPeer(state.active);
}

// A load that failed with no connection is not Telegram refusing to answer:
// the request never left. They read differently on purpose, because "did not
// answer" invites a retry that cannot work while the link is down.
function offlineNow() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}


// The four desktop shortcuts the window answers itself, since the browser's
// accelerators no longer reach the page.
function openSavedMessages() {
  const key = savedMessagesKey();
  if (!key) return;
  void openPeer(key);
}

function openArchiveFolder() {
  closeFolderPreview();
  state.folder = 'archive';
  renderDialogs();
  revealFolderChip($('#folders'));
}

function closeCurrentChat() {
  if (!state.active) return;
  // What is in the composer is the person's text, and the save that keeps it is
  // on a 250 ms timer. Closing the chat cancels that timer, so the write happens
  // here first: a window closed a moment after typing must not lose the draft.
  flushDraftSave();
  resetConversation();
  renderDialogs();
  const row = $('#chatlist .row[data-peer]');
  if (row) row.focus({ preventScroll: true });
}

// Alt+Up and Alt+Down walk the chat list the way the arrow keys walk it from
// inside: the visible order, one chat at a time.
function stepChat(direction) {
  const rows = $$('#chatlist .row[data-peer]');
  if (!rows.length) return;
  const at = rows.findIndex((row) => row.dataset.peer === state.active);
  const next = at < 0 ? (direction > 0 ? 0 : rows.length - 1)
    : Math.min(rows.length - 1, Math.max(0, at + direction));
  const row = rows[next];
  if (row) void openPeer(row.dataset.peer);
}

function chatHistoryFailure() {
  if (unreadJumpView?.unresolved && unreadJumpCurrent(unreadJumpView)) {
    return t('Could not open the first unread message. Your unread messages are unchanged.');
  }
  return t(linkedPostView ? 'Could not open this Telegram post.' : 'Could not load this chat.');
}

function resetConversation() {
  sharedMedia?.close(false);
  endOutgoingCall();
  cancelDraftSave();
  cancelServerDraft();
  closeJoinRequests();
  closeChatHeaderMenu(false);
  closeScheduled();
  // A roster belongs to the chat it was opened on. Leaving it open across a
  // switch would show one group's members under another group's title.
  closeMembers();
  closeViewer(false);
  closeChannelJoin();
  if (state.selectMode) stopSelect();
  clearBotLink();
  discardAttachment();
  closeOverlays();
  state.searchPeer = null;
  $('#palette-input').value = '';
  $('#palette-results').replaceChildren();
  setSearchContext(0);
  if (videoIntent) stopVideoWait(videoIntent);
  state.chatLoad++;
  state.pendingHistory = null;
  state.historyBefore = null;
  state.pendingOlderHistory = null;
  state.active = null;
  state.messages = [];
  renderPinnedBar();
  state.loadingOlder = false;
  state.readOutbox = 0;
  state.readInbox = 0;
  state.readInboxKnown = false;
  state.readOutboxByPeer.clear();
}

function updateReadOutbox(key, boundary) {
  const read = Math.max(state.readOutboxByPeer.get(key) || 0, boundary || 0);
  state.readOutboxByPeer.set(key, read);
  if (state.active === key) state.readOutbox = read;
}

// The cache preserves an explicit hidden edit across copies of the same
// revision. Live events may still carry a raw duplicate with less metadata.
function mergeEditVisibility(previous, incoming) {
  if (!previous || !incoming.edit_ts || previous.edit_ts !== incoming.edit_ts) return incoming;
  if (previous.edit_hide === true && incoming.edit_hide !== true) return { ...incoming, edit_hide: true };
  if (previous.edit_hide === false && incoming.edit_hide == null) return { ...incoming, edit_hide: false };
  return incoming;
}

// A channel post's view and comment counters only ride on some copies of it
// (history and live updates carry them, a bare edit may not), and they only
// grow. A copy without them, or with a lower count, keeps what is known so an
// edit cannot blank the counters or move them backwards.
function mergeCounters(previous, incoming) {
  if (!previous) return incoming;
  const views = Math.max(Number(previous.views) || 0, Number(incoming.views) || 0);
  const replies = Math.max(Number(previous.replies) || 0, Number(incoming.replies) || 0);
  if (views === (Number(incoming.views) || 0) && replies === (Number(incoming.replies) || 0)) return incoming;
  return { ...incoming, views, replies };
}

function hiddenTimedService(message) {
  return message?.media_kind === 'service' &&
    state.hiddenTimedServices.has(`${message.peer_key}/${message.msg_id}`);
}

// A hidden message is one this device keeps and does not show. The list belongs
// to this device alone - Telegram is never told - so showing it again is a
// change of view, not a request, and the message is still in state.messages
// either way.
//
// The view is keyed by account and chat together. Two accounts are two separate
// Telegrams and can hold the same peer key, so showing the hidden ones in one
// account must not show them in the other.
function hiddenScope(peerKey) {
  return `${signedInAccount()}|${peerKey}`;
}

function showHidden(peerKey) {
  return !!state.showHidden?.[hiddenScope(peerKey)];
}

function hiddenHere(message) {
  return message?.hidden === true && !showHidden(message.peer_key);
}

// Apply a history snapshot with the events that arrived while it was in flight.
// A quoted message belongs to one account and one chat: message ids are only
// unique inside a chat, and two accounts are two separate Telegrams. The scope
// is both, so switching either one can never show the other's quote.
function replyScope(key) {
  return `${signedInAccount()}|${key}`;
}

// The ids a page's answers are about: the messages the page quotes and does not
// carry itself. A current answer that covers one of these and does not include
// it is saying there is nothing to print - which is how a hidden original, or
// one the core no longer holds, arrives.
function coveredReplyTargets(page) {
  const ids = new Set();
  const present = new Set();
  for (const m of page || []) if (Number.isSafeInteger(m?.msg_id)) present.add(m.msg_id);
  for (const m of page || []) {
    if (Number.isSafeInteger(m?.reply_to) && m.reply_to > 0 && !present.has(m.reply_to)) ids.add(m.reply_to);
  }
  return ids;
}

function mergeReplyPreviews(key, replies, covered = null) {
  if (!key || !replies) return false;
  const current = state.replies?.[key] || {};
  const hidden = state.hiddenIDs?.[key];
  let changed = false;
  const next = { ...current };
  for (const [id, preview] of Object.entries(replies)) {
    // A page produced before a local hide still carries the line that was
    // hidden. The hide is the newer fact, so the older answer is refused.
    if (hidden && hidden.has(Number(id))) continue;
    if (JSON.stringify(current[id]) === JSON.stringify(preview)) continue;
    next[id] = preview;
    changed = true;
  }
  // An answer that covers an id and leaves it out says there is no preview for
  // it now. Keeping the entry we already had is how a hidden line outlives the
  // hide that removed it.
  if (covered) {
    for (const id of covered) {
      if (Object.prototype.hasOwnProperty.call(replies, String(id))) continue;
      if (Object.prototype.hasOwnProperty.call(next, String(id))) {
        delete next[String(id)];
        changed = true;
      }
    }
  }
  if (changed) state.replies = { ...(state.replies || {}), [key]: next };
  return changed;
}

// The answers are only ever read for a quote on screen, so the map is held to
// the messages the page still has rather than growing with every page read.
function pruneReplyPreviews(key, messages) {
  const current = state.replies?.[key];
  if (!current) return;
  const wanted = new Set(messages.filter((m) => m.reply_to).map((m) => m.reply_to));
  const next = {};
  for (const [id, preview] of Object.entries(current)) {
    if (wanted.has(Number(id))) next[id] = preview;
  }
  if (Object.keys(next).length !== Object.keys(current).length) {
    state.replies = { ...state.replies, [key]: next };
  }
}

function applyHistory(key, data, changes) {
  // A page that lands after the reader has left its chat is stale. The answers
  // and the messages are one page, so both are refused together: guarding the
  // answers alone left the messages of a page for another chat drawn into the
  // chat the reader is looking at.
  if (key !== state.active) return;
  // A deliberate jump - a linked post, a search hit - asks for one message by
  // name, so that message is kept even when this device hides it, and the row
  // says so. Everything else hidden stays out of the page.
  const aimed = Number(state.searchTarget) || 0;
  const byID = new Map((data.messages || []).filter((m) => m.peer_key === key && !hiddenTimedService(m) &&
    (!hiddenHere(m) || (aimed > 0 && m.msg_id === aimed))).map((m) => [m.msg_id, m]));
  // How many messages this device holds out of sight here, so the header menu
  // can offer them back without a second request.
  state.hiddenCount = Number(data.hidden_count) || 0;
  for (const change of changes) {
    if (change.message) {
      if (hiddenTimedService(change.message)) continue;
      const id = change.message.msg_id;
      const known = byID.get(id);
      if ((!change.edited || known) && (change.message.edit_ts || 0) >= (known?.edit_ts || 0) &&
          !staleCallUpdate(known, change.message)) {
        byID.set(id, mergeCounters(known, mergeEditVisibility(known, change.message)));
      }
    } else {
      for (const id of change.ids) {
        if (!change.kept) byID.delete(id);
        else if (byID.has(id)) byID.set(id, { ...byID.get(id), deleted: true });
      }
    }
  }
  // A send initiated while the refresh was pending may not be in its snapshot.
  const messages = [...byID.values()].sort((a, b) => a.msg_id - b.msg_id);
  messages.push(...state.messages.filter((m) => m.msg_id < 0 && !byID.has(m.msg_id)));
  const inbox = data.read_inbox || 0;
  // Older synthetic/core responses may have a positive cursor but never
  // prove a zero without the explicit provenance bit. Do not change the
  // cursor used by read receipt scheduling here; only its display provenance.
  const validInbox = telegramCursor(data.read_inbox);
  const inboxKnown = (data.read_inbox_known === true && (data.read_inbox === 0 || validInbox > 0)) ||
    (data.read_inbox_known == null && validInbox > 0);
  const outbox = state.readOutbox;
  updateReadOutbox(key, data.read_outbox);
  const peers = data.peers || {};
  // The core answers every quote in this page from what it already holds, so
  // the quote never asks for a message the app has. A message id is only unique
  // inside its chat, so the answers are kept under the chat they belong to:
  // keyed by id alone, two chats' message 10 would be the same entry.
  const scope = replyScope(key);
  const repliesChanged = mergeReplyPreviews(scope, data.replies, coveredReplyTargets(data.messages));
  const changed = repliesChanged || JSON.stringify(state.messages) !== JSON.stringify(messages) ||
    state.readInbox !== inbox || state.readInboxKnown !== inboxKnown || state.readOutbox !== outbox ||
    Object.keys(peers).some((id) => !isDeletedPeer(state.peers[id]) &&
      JSON.stringify(state.peers[id]) !== JSON.stringify(peers[id]));
  const wasEmpty = state.messages.length === 0;
  state.messages = messages;
  pruneReplyPreviews(scope, messages);
  state.readInbox = inbox;
  state.readInboxKnown = inboxKnown;
  for (const [key, peer] of Object.entries(peers)) {
    if (peer?.key === key && isDeletedPeer(peer)) showDeletedPeer(key);
  }
  rememberPeers(peers);
  // An identical refresh should not replace bubbles, cancel selections, or
  // reload an image the reader is already looking at.
  if (changed || wasEmpty) renderMessages();
  if (!messages.length && !data.refresh_failed && !(state.historyBefore > 0)) loadBotIntro();
}

async function openPeer(key, around = 0, linked = null, opts = {}) {
  sharedMedia?.close(false);
  // The Vault is the index of the peer it was opened for.
  if (vaultIndexView && vaultIndexView.peer !== key) closeVault();
  // Reading a chat is the end of needing to be told about it.
  dropNotificationsFor(key);
  const focusLatestHistory = !around && document.activeElement === $('#search-latest');
  // Opening an unread chat lands the reader on its first unread message, the
  // way Telegram does, instead of the bottom: the newest messages stay unread
  // until they are actually scrolled into view. "Back to latest" passes
  // latest: true so leaving the jump reaches the newest messages instead of
  // entering the unread window again.
  const channelHistory = key.startsWith('channel:');
  const rowAtOpen = state.dialogs.find((d) => d.peer.key === key)?.dialog || {};
  const unreadAtOpen = rowAtOpen.unread > 0 || rowAtOpen.unread_mark;
  let unreadJump = null;
  if (!around && !linked && !opts.latest) {
    const floor = telegramCursor(rowAtOpen.read_inbox);
    const top = telegramCursor(rowAtOpen.top_message);
    if (top && floor < top && unreadAtOpen && (channelHistory || !unreadJumpFailed.has(key))) {
      unreadJump = floor + 1;
    }
  }
  closeViewer(false);
  // Save only an outstanding draft for the view being left, before the
  // composer or its local storage key can belong to the next chat.
  flushDraftSave();
  clearBotLink();
  const retainPreview = linked === null && channelJoinCurrent(channelJoin) && channelJoin.peer === key && !channelJoin.joined;
  const mayJoin = key.startsWith('channel:') && (linked?.canJoin === true || retainPreview);
  const pendingJoin = mayJoin && (linked?.joinPending === true || (retainPreview && channelJoin.pending));
  // Capture the approval label and any refusal before closeChannelJoin clears the old view.
  const joinRequest = linked?.joinRequest === true || (retainPreview && channelJoin.joinRequest === true);
  const refusal = linked?.joinUnconfirmed ? 'Could not confirm membership. Reopen this channel to check.' :
    (retainPreview && channelJoin.refusal) || '';
  const fromLink = linked !== null || mayJoin;
  const linkAccount = signedInAccount();
  const scope = chatMenuScope();
  if (fromLink && (!linkAccount || accountView.changing)) return false;
  closeChannelJoin();
  closeChatInvite();
  closeFolderAdd();
  const openingPost = around > 0 && linked !== null;
  const account = openingPost ? signedInAccount() : '';
  if (openingPost && (!account || accountView.changing)) return false;
  // An unread jump uses the same around-history plumbing as a link, but is not
  // a linked post: it is this account's own chat, so no verify access, no
  // post identity, and the reader can leave the context freely.
  const jumpView = unreadJump !== null && !openingPost ? {
    peer: key, post: unreadJump, load: 0, account: linkAccount, scope, verifyAccess: false,
  } : null;
  discardAttachment();
  if (state.selectMode) stopSelect();
  // A header menu opened on the chat being left targets a load that is about
  // to stop being current, and every item in it would silently do nothing.
  // Close it with the chat it belongs to, as the viewer and the profile are.
  closeChatHeaderMenu(false);
  closeScheduled();
  if (videoIntent) stopVideoWait(videoIntent);
  endOutgoingCall();
  const load = ++state.chatLoad;
  const linkView = openingPost ? {
    peer: key, post: around, load, account, scope, verifyAccess: linked.verifyAccess === true,
  } : null;
  const aroundTarget = openingPost ? around : (jumpView ? jumpView.post : around);
  if (jumpView) jumpView.load = load;
  setSearchContext(aroundTarget, linkView, jumpView);
  closePeerProfile();
  const current = () => load === state.chatLoad &&
    (!fromLink || (!accountView.changing && signedInAccount() === linkAccount && chatMenuScope() === scope)) &&
    (!linkView || linkedPostCurrent(linkView));
  const showUnresolvedUnread = () => {
    jumpView.unresolved = true;
    state.messages = [];
    state.hasMore = false;
    state.historyBefore = null;
    state.chatEmpty = 'failed';
    state.chatError = state.chatDetail = '';
    renderMessages();
    return false;
  };
  const changes = [];
  state.pendingHistory = around ? null : changes;
  state.historyBefore = null;
  state.pendingOlderHistory = null;
  state.pendingNewerHistory = null;
  state.active = key;
  // The messages go, so the answers about them go with them - for every chat,
  // not just this one. The map is keyed by chat, and a bucket left behind by a
  // chat the reader has left is answers to questions nobody can ask again.
  state.replies = { [replyScope(key)]: {} };
  // Which messages this device has hidden in this chat, so an answer produced
  // before the hide cannot bring the line back when it lands afterwards.
  state.hiddenIDs = { [replyScope(key)]: new Set() };
  state.loadingOlder = false;
  state.loadingNewer = false;
  state.readOutbox = state.readOutboxByPeer.get(key) || 0;
  state.readInbox = 0;
  state.readInboxKnown = false;
  state.messages = [];
  renderPinnedBar();
  state.memFrom = state.memTo = 0;
  state.msgCtx = null;
  state.pinBottom = true;
  state.chatEmpty = 'loading';
  state.chatError = '';
  state.replyTo = null;
  state.editing = null;
  const eb = $('#edit-bar'); if (eb) eb.hidden = true;
  // Don't let back-scrolling compete with the first page while it is in flight.
  state.hasMore = false;
  restoreDraft();
  $('#reply-bar').hidden = true;
  const peer = peerOf(key);
  if (peer) renderChatHead(peer);
  if (!around && linked?.botAttempt) showBotLink(linked.botAttempt);
  $('#empty-chat').hidden = true;
  $('#chat-pane').hidden = false;
  $('#app').classList.add('reading');
  const channelPreview = mayJoin ? {
    peer: key, account: linkAccount, scope, load, status: null, busy: false, joined: false,
    pending: pendingJoin, joinRequest, refusal,
  } : null;
  if (channelPreview) {
    channelJoin = channelPreview;
    setChannelJoinLock(true); // Block sending before the history response arrives.
  }
  if (!selectExistingChat(opts.sourceRow)) renderDialogs();
  const box = $('#messages');
  box.replaceChildren();
  if (focusLatestHistory) box.focus({ preventScroll: true });
  const loading = setTimeout(() => {
    if (current() && !box.childElementCount) {
      box.innerHTML = `<div class="hit-empty" role="status">${esc(t('Loading…'))}</div>`;
    }
  }, 150);

  let allowPreview = true;
  let previewLength = 0;
  const params = new URLSearchParams({ peer: key, limit: '50' });
  const aroundID = around || (jumpView ? jumpView.post : 0);
  if (aroundID) params.set('around', String(aroundID));
  // A jump aims at a message that arrived while the chat was closed, so it is
  // usually not in the cache: the route has to fetch the window from Telegram,
  // the same way a linked post does. Without this every channel with unread
  // opened on "Could not open the first unread message".
  if (jumpView && jumpView.post > 0) params.set('refill', '1');
  if (useBridge() && !fromLink && (!aroundID || jumpView)) params.set('open', '1');
  if (linkView) {
    params.set('linked', '1');
    if (linkView.verifyAccess) params.set('verify_access', '1');
  }
  if (channelPreview && !around) params.set('verify_access', '1');
  const preview = aroundID || channelPreview ? Promise.resolve() :
    api('/api/messages?' + params + '&cached=1').then((data) => {
      if (!current() || !allowPreview || !data.messages?.some((m) => m.peer_key === key)) return;
      previewLength = data.messages.length;
      applyHistory(key, data, changes);
    }).catch(() => { /* The normal history request can still succeed. */ });

  try {
    const data = await api('/api/messages?' + params);
    if (!current()) return false;
    allowPreview = false;
    if (channelPreview && data.refresh_failed) throw new Error(t('Telegram did not answer.'));
    if (linkView && !data?.messages?.some(msg => msg.peer_key === key && msg.msg_id === around)) {
      throw new Error(chatHistoryFailure());
    }
    if (!channelHistory && jumpView && data?.messages && !data.messages.some(msg => msg.peer_key === key && msg.msg_id === jumpView.post) &&
        data.read_inbox != null && telegramCursor(data.read_inbox) >= jumpView.post) {
      // The boundary the list promised is gone: every message was read or
      // deleted while the chat was being opened. Show the chat normally.
      unreadJumpFailed.add(key);
      jumpView.post = 0;
      setSearchContext(0, null, null);
    }
    state.historyBefore = aroundID ? null : wireHistoryCursor(data);
    applyHistory(key, data, changes);
    if (!peer && peerOf(key)) renderChatHead(peerOf(key));
    if (channelPreview && !data.refresh_failed) showChannelJoin(channelPreview, peerOf(key)?.title);
    // The server's around window is bounded (radius 20, at most 41 rows): a
    // jump always has something above its window until the core says
    // otherwise, so hasMore must not wait for a 50-row page that around never
    // returns. Older pages load through loadOlder; newer pages through
    // loadNewer and Back to latest.
    state.hasMore = jumpView ? true :
      (!around && (state.historyBefore === null
        ? data.messages?.length >= 50 || (data.refresh_failed && state.messages.length > 0)
        : state.historyBefore > 0));
    paintOlderHistoryControl();
    if (aroundID) {
      const hit = box.querySelector(`.msg[data-id="${aroundID}"]`);
      if (hit) {
        if (linkView) {
          hit.scrollIntoView({ block: 'center' });
          // A private link stays in its verified history path until the
          // exact post is available. Latest history is a separate choice.
          $('#search-latest').hidden = false;
          hit.classList.add('linked');
          setTimeout(() => hit.classList.remove('linked'), 2400);
        } else {
          // The first unread message sits one bubble in from the top, with
          // its context above: the divider leads the viewport, not the bubble.
          // Scrolling the bubble itself to the top put the divider off screen
          // above it, so the landing began with a message and no boundary.
          const divider = hit.previousElementSibling;
          const anchor = divider?.classList.contains('divider')
            ? (divider.previousElementSibling || divider) : hit;
          anchor.scrollIntoView({ block: 'start' });
        }
        // Either kind of jump puts the reader on the message itself, so the
        // next Tab continues from it and screen readers announce the landing.
        hit.tabIndex = -1;
        hit.focus({ preventScroll: true });
        if (jumpView && channelHistory) jumpView.visible = visibleUnreadIDs(box);
      } else if (jumpView) {
        // Latest is an explicit choice when we cannot locate the first unread
        // post. Do not navigate there, or acknowledge unseen posts, on failure.
        if (channelHistory) return showUnresolvedUnread();
        // The boundary is not in the cache: open from the bottom once, then
        // stop trying, so a stale boundary can never loop the reader.
        unreadJumpFailed.add(key);
        unreadJumpView = null;
        setSearchContext(0, null, null);
        state.hasMore = true;
        void openPeer(key);
        return true;
      }
      return !!hit;
    }
    if (data.refresh_failed) {
      // The cache was served and the live page was not. Why it was not decides
      // what the window says: a view the reader already left says nothing, and
      // a rate limit or a slow answer is a wait to name, not a failure to
      // report in red. Only a real fault keeps the error notice.
      const reason = data.refresh_reason || '';
      if (reason === 'retired' || reason === 'cancelled') return true;
      const waited = reason === 'flood_wait';
      const slow = reason === 'deadline';
      if (!state.messages.length) {
        state.chatEmpty = 'failed';
        state.chatError = '';
        state.chatDetail = t(offlineNow() ? 'You are not connected.' :
          waited ? 'Telegram asked us to wait a moment.' :
            slow ? 'Telegram is slow to answer.' : 'Telegram did not answer.');
        applyHistory(key, data, changes);
      } else if (waited) {
        toast(t('Telegram asked us to wait. Showing cached messages.'));
      } else if (slow) {
        toast(t('Telegram is slow to answer. Showing cached messages.'));
      } else {
        toast(t('Showing cached messages. Use Reload history to try again.'), true);
      }
      return true;
    }
    if (!state.messages.length) {
      state.chatEmpty = 'empty';
      applyHistory(key, data, changes);
    }
    // Chats may have taken the reader back to the list during this request.
    // Keep the loaded history, but do not mark an unseen chat as read.
    if (!$('#app').classList.contains('reading')) return true;
    // A local stand-in has a synthetic id, not a Telegram read boundary.
    const maxID = state.messages.reduce((top, m) => m.peer_key === key &&
      Number.isInteger(m.msg_id) && m.msg_id <= 2147483647 ? Math.max(top, m.msg_id) : top, 0);
    const row = state.dialogs.find((d) => d.peer.key === key);
    const sameSession = () => !accountView.changing && linkAccount && signedInAccount() === linkAccount && chatMenuScope() === scope;
    // An unread jump leaves the chat unread: only the messages actually seen
    // on screen are consumed, by the visibility scanner, once they arrive.
    const preserveUnread = channelHistory && (opts.latest || unreadAtOpen || row?.dialog?.unread > 0 || row?.dialog?.unread_mark);
    if (maxID && !channelPreview && !jumpView && !preserveUnread && sameSession() && (row || !channelHistory)) {
      api('/api/read', { method: 'POST', body: JSON.stringify({ peer: key, max_id: maxID }) }).catch(() => {});
      // A successful request is not proof the badge can be cleared: a
      // newer arrival may already be cached. Wait for scoped dialog_meta.
    }
    return true;
  } catch (err) {
    await preview;
    if (!current()) return false;
    if (jumpView && !linkView && err.status === 404) {
      // The boundary may be gone because it has already been read elsewhere or
      // deleted. That is not a failure of the jump, and it is the same answer for
      // a channel as for a chat: open the chat normally. Only a boundary that is
      // still ahead of the read cursor and still missing is unresolved.
      const floor = telegramCursor(rowAtOpen.read_inbox);
      if (!(floor >= jumpView.post)) {
        if (channelHistory) return showUnresolvedUnread();
      }
      // The unread boundary is not in the cache (the core answers 404 when a
      // message is gone). The missing-row fallback only ran after a successful
      // reply; a thrown 404 must open from the bottom exactly once instead of
      // showing a failure for an ordinary read.
      unreadJumpFailed.add(key);
      unreadJumpView = null;
      setSearchContext(0, null, null);
      state.hasMore = true;
      void openPeer(key);
      return true;
    }
    if (err.code === 'jump_unavailable' && jumpView) {
      // Telegram did not answer with the window. That is not the unread being
      // lost, and it is not something "Try again" alone can describe: the chat
      // opens at the newest messages and says what happened.
      unreadJumpView = null;
      setSearchContext(0, null, null);
      state.hasMore = true;
      toast(t(offlineNow()
        ? 'You are not connected. The unread messages will load when the connection returns.'
        : 'Telegram did not answer with the unread messages. Opened the newest ones instead.'), true);
      void openPeer(key, 0, { latest: true });
      return true;
    }
    if (state.messages.length) {
      state.hasMore = previewLength >= 50;
      toast(t('Showing cached messages. Use Reload history to try again.'), true);
    } else {
      state.chatEmpty = 'failed';
      state.chatError = '';
      // The core's reason is diagnostic and arrives in English, so it is carried
      // as the element's title instead of being spliced into an Arabic sentence.
      state.chatDetail = String(err.message || '').trim();
      const detail = state.chatDetail ? ` title="${esc(state.chatDetail)}"` : '';
      const failure = linkView && err.code === 'history_refill_stale'
        ? t('The chat changed while opening this post. Try again.') : chatHistoryFailure();
      box.innerHTML = `<div class="hit-empty hit-empty-failed" role="status"${detail}>${esc(failure)} <button type="button" class="btn-ghost" id="chat-retry">${esc(t('Try again'))}</button></div>`;
      // A landing whose window would not open still needs its way out. The strip
      // above the history used to carry it; with the strip gone the button over
      // the composer does, and a retry screen with no messages to scroll is
      // exactly where the bubble would otherwise stay hidden.
      if (unreadJumpView && unreadJumpCurrent(unreadJumpView)) {
        $('#jump').hidden = false;
        paintJumpOffset();
      }
    }
    return false;
  } finally {
    clearTimeout(loading);
    if (current()) state.pendingHistory = null;
  }
}

function noteOlderDeletion(ids, kept) {
  const pending = state.pendingOlderHistory;
  if (!pending?.current() || pending.overflow || !Array.isArray(ids)) return;
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id <= 0 || id >= pending.before) continue;
    if (pending.deleted.get(id) === false) continue;
    if (!pending.deleted.has(id) && pending.deleted.size >= 256) {
      // Discard this response rather than forgetting just one deletion.
      pending.overflow = true;
      pending.deleted.clear();
      return;
    }
    pending.deleted.set(id, kept === true);
  }
}

async function loadOlder() {
  if ((state.searchTarget && !(unreadJumpView && unreadJumpCurrent(unreadJumpView))) ||
      state.loadingOlder || !state.active || accountView.changing) return;
  // Rows the window dropped while the reader was at the bottom are still in
  // memory: they come back before the core is asked for anything.
  if (state.memFrom > 0) {
    prependWindow(Math.max(0, state.memFrom - MESSAGE_PAGE), state.memFrom);
    return;
  }
  if (!state.hasMore) return;
  const load = state.chatLoad, key = state.active, scope = chatMenuScope();
  const before = state.historyBefore ?? state.messages.find(m => m.msg_id > 0)?.msg_id;
  if (!Number.isSafeInteger(before) || before <= 0) return;
  const pending = {
    before, deleted: new Map(), overflow: false,
    current: () => state.pendingOlderHistory === pending && state.chatLoad === load &&
      state.active === key && chatMenuScope() === scope && !accountView.changing,
  };
  state.pendingOlderHistory = pending;
  state.loadingOlder = true;
  paintOlderHistoryControl();
  const marker = $('#load-more');
  if (marker && state.historyBefore === null) marker.hidden = false;
  try {
    const data = await api(historyPageURL(key, before));
    if (!pending.current() || pending.overflow) return;
    const next = wireHistoryCursor(data, before);
    if (state.historyBefore !== null && next === null) {
      // Cache fallback cannot tell us that a live page ended or advanced.
      toast(t('Could not load this chat.'), true);
      return;
    }
    const known = new Set(state.messages.map(m => m.msg_id));
    const snapshot = Array.isArray(data.messages) ? data.messages : [];
    const older = snapshot
      .filter(m => m?.peer_key === key && Number.isSafeInteger(m.msg_id) && m.msg_id > 0 &&
        m.msg_id < before && !known.has(m.msg_id) && !hiddenTimedService(m) && !hiddenHere(m) &&
        pending.deleted.get(m.msg_id) !== false)
      .map(m => pending.deleted.get(m.msg_id) === true ? { ...m, deleted: true } : m)
      .sort((a, b) => a.msg_id - b.msg_id);
    const peers = data.peers || {};
    for (const [key, peer] of Object.entries(peers)) {
      if (peer?.key === key && isDeletedPeer(peer)) showDeletedPeer(key);
    }
    rememberPeers(peers);
    // An older page brings quotes too, and the core answered them in the same
    // shape as the first page: without this the previews only ever arrive with
    // the initial history.
    if (key === state.active) mergeReplyPreviews(replyScope(key), data.replies);
    if (next !== null) {
      state.historyBefore = next;
      state.hasMore = next > 0;
    } else if (!older.length && !data.refresh_failed && !snapshot.length) {
      state.hasMore = false;
    }
    if (older.length) {
      state.messages = older.concat(state.messages);
      // The old window shifted right in the backing array.
      state.memTo += older.length;
      prependWindow(0, older.length);
    } else if (!state.messages.length && next === 0) {
      renderMessages();
      loadBotIntro();
    } else if (next === 0) {
      // Even an empty last page removes the control above the reader.
      const box = $('#messages');
      const anchors = visibleMessageAnchors(box);
      paintOlderHistoryControl();
      restoreMessageAnchor(box, anchors);
    }
  } catch (err) {
    if (pending.current()) toast(err.message, true);
  } finally {
    if (state.pendingOlderHistory === pending) {
      state.pendingOlderHistory = null;
      state.loadingOlder = false;
      const m2 = $('#load-more');
      if (m2) m2.hidden = true;
      paintOlderHistoryControl();
    }
  }
}

// jumpToBeginning walks the chat back to its first message through the same
// older-history loader the scroll uses, then puts the reader on the oldest
// bubble. It is bounded so a huge channel cannot pin the page: after
// JUMP_BEGINNING_PAGES pages with history still remaining it stops at the
// oldest message loaded so far and says so. A page that changes nothing —
// a failed request, a cache that cannot advance the cursor — ends the walk
// on that page, so a flaky connection costs one failed request, not sixty;
// the failure toast comes from the loader and the cap sentence is only shown
// when the chat genuinely has more. Any chat switch, reload or account
// change ends it at once.
const JUMP_BEGINNING_PAGES = 60;
let jumpBeginning = null;

async function jumpToBeginning(target) {
  const key = state.active, load = state.chatLoad, scope = chatMenuScope();
  if (!key || !scope || state.searchTarget || accountView.changing || state.selectMode) return;
  if (!chatHeaderMenuCurrent(target) && state.active !== key) return;
  if (jumpBeginning) return;
  const view = { key, load, scope };
  const current = () => state.active === view.key && state.chatLoad === view.load && chatMenuScope() === view.scope && !accountView.changing;
  jumpBeginning = view;
  let pages = 0, capped = false, stalled = false;
  try {
    while (pages < JUMP_BEGINNING_PAGES) {
      if (!current() || state.searchTarget || state.loadingOlder) break;
      if (!state.hasMore && state.memFrom === 0) break;
      // Progress is measured for this page only: the cursor the loader will
      // ask from (the wire cursor, or the oldest loaded id when the endpoint
      // does not send one), the in-memory window, the oldest id and the count.
      const oldestBefore = state.messages.find((m) => m.msg_id > 0)?.msg_id ?? 0;
      const cursorBefore = state.historyBefore ?? oldestBefore;
      const memBefore = state.memFrom;
      const countBefore = state.messages.length;
      await loadOlder();
      if (!current()) return;
      pages++;
      const oldestAfter = state.messages.find((m) => m.msg_id > 0)?.msg_id ?? 0;
      const cursorAfter = state.historyBefore ?? oldestAfter;
      const progressed = state.memFrom !== memBefore || cursorAfter !== cursorBefore ||
        oldestAfter !== oldestBefore || state.messages.length !== countBefore;
      // An empty page with an advancing cursor is real progress and continues.
      // No change at all — a failed request or a loader that refused to move
      // the cursor — stops here rather than retrying the same page.
      if (!progressed) { stalled = true; break; }
      if (!state.hasMore && state.memFrom === 0) break;
      // Give the frame back between pages so the reader can still interact.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // The cap toast is only for a walk that used its whole page budget with
    // history genuinely remaining: not for a stalled (failed) page, and not for
    // a break the loop took for another reason (loadingOlder, a chat switch).
    if (current() && !stalled && pages >= JUMP_BEGINNING_PAGES && (state.hasMore || state.memFrom > 0)) capped = true;
    if (!current()) return;
    const node = state.messages.find((m) => m.msg_id > 0);
    const row = node ? $('#messages').querySelector(`.msg[data-id="${CSS.escape(String(node.msg_id))}"]`) : null;
    if (row) {
      row.scrollIntoView({ block: 'start' });
      if (document.activeElement === document.body || !$('#messages').contains(document.activeElement)) {
        // Keep keyboard focus with the reader's jump, not back at the menu.
        $('#messages').focus({ preventScroll: true });
      }
    } else {
      $('#messages').scrollTop = 0;
    }
    // A capped walk means there is genuinely more history; a stalled walk is a
    // failure the loader already reported, and blaming the size of the chat
    // for it would be the wrong sentence.
    if (capped) toast(t('Stopped at the oldest message loaded so far. Reload the chat to fetch older history.'), true);
  } finally {
    if (jumpBeginning === view) jumpBeginning = null;
  }
}

// loadNewer fetches the page of messages immediately newer than the newest one
// loaded, for a reader walking down from an unread jump whose window is bounded
// by the server (radius 20). The after page is appended and cached by the core;
// state.hasMore stays for the older direction, so this checks the chat's own
// top_message to know whether anything newer exists.
async function loadNewer() {
  // Only an unread jump lands on a bounded window short of the newest message;
  // an ordinary open loads the latest page, so there is nothing newer to ask
  // for there.
  if (!unreadJumpView || !unreadJumpCurrent(unreadJumpView)) return;
  if (!state.active || !state.messages.length || state.loadingNewer) return;
  const key = state.active;
  const row = state.dialogs.find((d) => d.peer.key === key);
  const top = telegramCursor(row?.dialog?.top_message);
  const newest = state.messages.reduce((max, m) => m.peer_key === key &&
    Number.isSafeInteger(m.msg_id) && m.msg_id > 0 ? Math.max(max, m.msg_id) : max, 0);
  if (!top || !newest || newest >= top) return;
  const load = state.chatLoad, scope = chatMenuScope();
  const pending = {
    after: newest,
    current: () => state.pendingNewerHistory === pending && state.chatLoad === load &&
      state.active === key && chatMenuScope() === scope && !accountView.changing,
  };
  state.pendingNewerHistory = pending;
  state.loadingNewer = true;
  try {
    const data = await api(`/api/messages?peer=${encodeURIComponent(key)}&after=${newest}&limit=50`);
    if (!pending.current()) return;
    const snapshot = Array.isArray(data.messages) ? data.messages : [];
    const known = new Set(state.messages.map((m) => m.msg_id));
    const newer = snapshot
      .filter(m => m?.peer_key === key && Number.isSafeInteger(m.msg_id) && m.msg_id > newest &&
        !hiddenTimedService(m) && !hiddenHere(m) && !known.has(m.msg_id))
      .sort((a, b) => a.msg_id - b.msg_id);
    state.loadingNewer = false;
    // A newer page brings quotes too, in the same shape as every other page.
    // This is where a fresh message lands, and the message it quotes is usually
    // above the bounded window the reader walked down from, so without the
    // merge the newest quote on screen is the one that reads "Press to load the
    // original message".
    const scope = replyScope(key);
    mergeReplyPreviews(scope, data.replies, coveredReplyTargets(data.messages));
    if (newer.length) {
      const box = $('#messages');
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
      state.messages = state.messages.concat(newer);
      pruneReplyPreviews(scope, state.messages);
      appendDOM(newer);
      // The reader was at the bottom of the window: keep them at the bottom so
      // the freshly loaded page is in view and the walk continues down to the
      // newest message instead of stopping at the old edge.
      if (atBottom) box.scrollTop = box.scrollHeight;
    }
  } catch (err) {
    if (pending.current()) toast(err.message, true);
  } finally {
    if (state.pendingNewerHistory === pending) {
      state.pendingNewerHistory = null;
      state.loadingNewer = false;
    }
  }
}

function appendMessage(msg, edited = false) {
  // A plain search hit or linked post is a window on its own; an unread jump
  // is the chat's real contiguous history, so an arrival is kept in the list
  // (and lands on the badge) even while the reader is above it.
  const jumpingHistory = unreadJumpView && unreadJumpCurrent(unreadJumpView);
  if ((state.searchTarget && !jumpingHistory) || !state.active || msg.peer_key !== state.active) return;
  const known = state.messages.findIndex((m) => m.msg_id === msg.msg_id);
  // An edit to an unloaded older message is not a new bubble at the bottom.
  if ((edited && known < 0) || (known >= 0 && (
    (msg.edit_ts || 0) < (state.messages[known].edit_ts || 0) || staleCallUpdate(state.messages[known], msg)
  ))) return;
  if (!state.messages.length) {
    if (botIntroView?.target.key === msg.peer_key) botIntroView = null;
    $('#bot-intro')?.remove();
  }
  const box = $('#messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  if (known >= 0) {
    // The same message again: an edit, a receipt, a reaction.
    const previous = state.messages[known];
    msg = mergeCounters(previous, mergeEditVisibility(previous, msg));
    state.messages[known] = msg;
    replaceRow(msg, previous);
  } else {
    // A copy of a message this machine already showed locally takes that
    // bubble's place instead of appearing a second time under it.
    const local = msg.out
      ? state.messages.findIndex((m) => m.local && m.out && m.text === msg.text && Math.abs((m.ts || 0) - (msg.ts || 0)) <= 300)
      : -1;
    if (local >= 0) {
      state.messages[local] = msg;
      replaceRow(msg);
    } else {
      state.messages.push(msg);
      // The window is not at the newest message when the reader is up in the
      // history: the bubble is drawn when they come back down to it.
      appendDOM([msg]);
    }
  }
  if (!atBottom) { $('#jump').hidden = false; paintJumpOffset(); }
}

/* ---------- first conversation with a bot ---------- */

let botIntroView = null;
let botLinkView = null;

function botLinkTarget() {
  const account = state.status?.self?.id;
  const peer = peerOf(state.active);
  if (!account || state.status?.state !== 'ready' || accountView.changing ||
      state.searchTarget || peer?.kind !== 'user' || !peer.bot) return null;
  return { key: peer.key, account: String(account), load: state.chatLoad, scope: accountView.snapshot?.scope || '' };
}

function clearBotLink() {
  botLinkView = null;
  $('#bot-link-start').hidden = true;
  $('#bot-link-label').textContent = '';
  $('#bot-link-status').textContent = '';
}

function showBotLink(attempt) {
  const target = botLinkTarget();
  if (!target || !/^[a-f0-9]{32}$/.test(attempt)) return;
  botLinkView = { target, attempt, used: false };
  const peer = peerOf(target.key);
  $('#bot-link-label').textContent = peer.title || peer.username || t('Telegram bot');
  $('#bot-link-status').textContent = t('Start sends this link’s parameter to the bot.');
  $('#bot-link-confirm').disabled = false;
  $('#bot-link-start').hidden = false;
}

async function startLinkedBot() {
  const view = botLinkView;
  if (!view || view.used || !sameBotView(view.target, botLinkTarget())) return;
  view.used = true;
  $('#bot-link-confirm').disabled = true;
  $('#bot-link-status').textContent = t('Starting bot…');
  const current = () => view === botLinkView && sameBotView(view.target, botLinkTarget());
  try {
    const result = await api('/api/bot/start', {
      method: 'POST',
      body: JSON.stringify({ peer: view.target.key, attempt: view.attempt, linked: true }),
    });
    if (!current()) return;
    if (result?.message?.peer_key === view.target.key) {
      appendMessage(result.message);
      touchDialog(view.target.key, result.message);
    }
    $('#bot-link-status').textContent = t('Start sent. Waiting for the bot to reply.');
  } catch (_) {
    if (current()) $('#bot-link-status').textContent = t('Could not confirm Start. Open the original bot link to try again.');
  }
}


function botViewTarget() {
  const account = state.status?.self?.id;
  const peer = peerOf(state.active);
  if (botLinkView || !account || state.status?.state !== 'ready' || accountView.changing || state.searchTarget ||
      state.messages.length || peer?.kind !== 'user' || !peer.bot) return null;
  return { key: peer.key, account: String(account), load: state.chatLoad, scope: accountView.snapshot?.scope || '' };
}

function sameBotView(a, b) {
  return a && b && a.key === b.key && a.account === b.account && a.load === b.load && a.scope === b.scope;
}

function loadBotIntro() {
  const target = botViewTarget();
  if (!target || sameBotView(botIntroView?.target, target)) return;
  const view = { target, info: null, busy: false, completed: false, status: '' };
  botIntroView = view;
  api('/api/bot/intro?peer=' + encodeURIComponent(target.key)).then(({ intro }) => {
    if (view !== botIntroView || !sameBotView(target, botViewTarget()) || !/^[a-f0-9]{32}$/.test(intro?.attempt)) return;
    view.info = intro;
    renderMessages();
  }).catch(() => { /* A failed live check is not proof that the bot is new. */ });
}

function botIntroMarkup() {
  const view = botIntroView;
  if (!view?.info || !sameBotView(view.target, botViewTarget())) return '';
  const peer = peerOf(view.target.key);
  const name = peer.title || peer.username || t('Telegram bot');
  const description = view.info.description || t('Start this bot to begin the conversation.');
  return `<section class="bot-intro" id="bot-intro" aria-labelledby="bot-intro-title">
    ${avatarHTML(view.target.key, name)}
    <div class="bot-intro-tag">${esc(t('Telegram bot'))}</div>
    <h4 id="bot-intro-title" dir="auto">${esc(name)}</h4>
    <p class="bot-intro-description" dir="auto">${esc(description)}</p>
    <button class="primary" type="button" id="bot-start"${view.busy || view.completed ? ' disabled' : ''}>${esc(t(view.busy ? 'Starting bot…' : 'Start'))}</button>
    <p id="bot-intro-status" class="bot-intro-status" role="status">${esc(view.status)}</p>
  </section>`;
}

function updateBotStartControl(view) {
  const button = $('#bot-start');
  if (!button) return;
  button.disabled = view.busy || view.completed;
  button.textContent = t(view.busy ? 'Starting bot…' : 'Start');
  $('#bot-intro-status').textContent = view.status;
}

async function startCurrentBot() {
  const view = botIntroView;
  if (!view?.info || view.busy || view.completed || !sameBotView(view.target, botViewTarget())) return;
  view.busy = true;
  view.status = t('Sending the start command to this bot.');
  updateBotStartControl(view);
  try {
    const result = await api('/api/bot/start', {
      method: 'POST',
      body: JSON.stringify({ peer: view.target.key, attempt: view.info.attempt }),
    });
    if (view !== botIntroView || !sameBotView(view.target, botViewTarget())) return;
    if (result?.already_started) {
      openPeer(view.target.key);
      return;
    }
    if (result?.message && result.message.peer_key === view.target.key) {
      appendMessage(result.message);
      touchDialog(view.target.key, result.message);
      $('#composer').focus();
      return;
    }
    view.status = t('Start sent. Waiting for the bot to reply.');
  } catch (err) {
    if (view !== botIntroView || !sameBotView(view.target, botViewTarget())) return;
    view.status = t('Could not confirm Start. Reload the conversation before trying again.');
  }
  view.busy = false;
  view.completed = true;
  updateBotStartControl(view);
}

/* ---------- composer ---------- */

function textSendView(peer) {
  const account = signedInAccount(), scope = chatMenuScope(), load = state.chatLoad;
  if (!peer || peer !== state.active || !account || accountView.changing) return null;
  return () => !accountView.changing && signedInAccount() === account && chatMenuScope() === scope &&
    state.active === peer && state.chatLoad === load;
}

// Telegram's message and caption ceiling, in UTF-16 code units (what
// String.length counts: an emoji outside the BMP is two units). Mirrors
// MaxMessageTextUnits in internal/tg/message_limit.go and the server refuses
// anything longer before it reaches Telegram.
const MESSAGE_UNIT_LIMIT = 4096;
const COUNTER_FROM = 3800;

function messageTextUnits(text) {
  return String(text || '').length;
}

/* ---------- voice notes ---------- */
// The row carries one primary control: the mic while the composer is empty, Send
// the moment there is text or a staged attachment. The mic is drawn only when
// the core reports voice support and a recorder is installed, so a build without
// capture shows no button rather than one that records nothing.
//
// The capture half installs itself in voiceCapture: { start, stop, cancel }.
// The core reports what it can do as a capabilities object on /api/state, which
// the page keeps at state.status: `caps: { voice: true }`, absent or empty when
// nothing is supported. Video calls will want the same seam.
let voiceCapture = null;
// The meter's number is the microphone's own level, not an animation: the root
// mean square of the samples the analyser delivered, on a 0..1 scale. A muted or
// dead microphone delivers zeros and the meter reads flat, which is the point - a
// meter that moves when nothing is captured is worse than no meter at all.
const VOICE_SILENCE_RMS = 0.004;
const VOICE_FULL_RMS = 0.25;
const VOICE_METER_BARS = 28;
function voiceLevelFromSamples(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  if (!(rms > VOICE_SILENCE_RMS)) return 0;
  // A conversational voice sits well below full scale, so the curve is a square
  // root: quiet speech still shows, and a loud one stops short of the ceiling.
  return Math.min(1, Math.sqrt((rms - VOICE_SILENCE_RMS) / VOICE_FULL_RMS));
}
// The meter is a short history of those numbers, oldest first, the newest at the
// inline end. Heights are percentages so the drawing follows the theme's box.
function voiceMeterShape(levels) {
  const out = [];
  for (let i = 0; i < VOICE_METER_BARS; i++) {
    const level = (levels && levels[levels.length - VOICE_METER_BARS + i]) || 0;
    out.push(Math.round(Math.max(6, Math.min(100, level * 100))));
  }
  return out;
}
function paintVoiceMeter(levels) {
  const meter = $('#voice-meter');
  if (!meter) return;
  meter.classList.remove('unavailable');
  meter.removeAttribute('title');
  let html = '';
  for (const height of voiceMeterShape(levels)) html += `<i style="height:${height}%"></i>`;
  meter.innerHTML = html;
}
// A flat meter has two possible causes and they look identical: the microphone
// is muted or dead, or the meter never got a buffer at all. Only the first is
// the person's to fix, so the second says so in words instead of drawing a
// floor that would read as silence.
function paintVoiceMeterUnavailable() {
  const meter = $('#voice-meter');
  if (!meter) return;
  meter.classList.add('unavailable');
  meter.textContent = t('The level cannot be read');
  meter.title = t('The level cannot be read');
}
// The analyser reads the same stream the recorder is writing, so the meter cannot
// disagree with the recording. If the runtime has no analyser the recording goes
// ahead and the meter stays flat, rather than showing a level nothing measured.
function startVoiceMeter(session) {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context || !session.stream) {
    paintVoiceMeterUnavailable();
    return;
  }
  try {
    const ctx = new Context();
    const source = ctx.createMediaStreamSource(session.stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const levels = [];
    session.meter = {
      ctx,
      timer: setInterval(() => {
        try {
          analyser.getFloatTimeDomainData(samples);
          levels.push(voiceLevelFromSamples(samples));
          if (levels.length > VOICE_METER_BARS) levels.shift();
          session.peaks = levels.slice();
          paintVoiceMeter(levels);
        } catch (e) { /* a meter that cannot read must not stop the recording */ }
      }, 60),
    };
  } catch (e) {
    // No analyser on this runtime: the recording continues and the bar says the
    // level cannot be read, rather than showing a silence nobody measured.
    session.meter = null;
    paintVoiceMeterUnavailable();
  }
}
// The harness reads the same two functions the meter uses, so the mapping is
// tested as a number rather than by looking at pixels: a louder signal must read
// higher and silence must read flat, whatever the drawing does with it.
window.__unoVoice = { levelFromSamples: voiceLevelFromSamples, meterShape: voiceMeterShape, paint: paintVoiceMeter, unavailable: paintVoiceMeterUnavailable, save: saveVoiceWave, wave: voiceWave, peaks: peaksFromAudioBuffer, fromInfo: voiceWaveFromInfo, field: voiceWaveformField };
function stopVoiceMeter(session) {
  const meter = session.meter;
  session.meter = null;
  if (!meter) return;
  clearInterval(meter.timer);
  try { meter.ctx.close(); } catch (e) { /* already closed */ }
  paintVoiceMeter([]);
}
let voiceRecording = null;   // { startedAt, tick }
// A recorder that could use a microphone is not a microphone. The row asks for
// the device list at boot and again whenever it changes, so a machine with no
// capture device shows no mic rather than a control that fails when pressed.
let voiceInputPresent = false;

// The capture half. MediaRecorder over the default microphone, installed only
// where the browser can actually record; the row still needs the core to report
// voice support before it draws a mic, so a build or a machine without capture
// shows no button rather than one that does nothing.
// How long a permission request may take before the start is abandoned. A
// prompt that is never answered, or a runtime that never settles the request,
// would otherwise leave `pending` set forever and the button refusing every
// start until the page is reloaded - a microphone that never works again in
// that session is the same user-visible failure as no microphone at all.
const VOICE_START_TIMEOUT_MS = 12000;

// getUserMedia with a bound. A stream that arrives after the bound is stopped
// rather than dropped: the person asked to record and then stopped waiting, and
// a track nobody holds is a lit indicator with no recording behind it.
function microphoneWithin(ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('the microphone did not answer in time'));
    }, ms);
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      if (settled) {
        try { stream.getTracks().forEach((track) => track.stop()); } catch (e) { /* already gone */ }
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(stream);
    }, (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

function installVoiceCapture() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder !== 'function') return;
  const pickType = () => ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
    .find((type) => { try { return MediaRecorder.isTypeSupported(type); } catch (e) { return false; } }) || '';
  // Everything a recording owns lives on the session that owns it: its stream, its
  // recorder, its chunks, its start time and its destination. Keeping any of them
  // beside the recorder - in this closure - meant a second recording that began
  // while the first was stopping rewrote them, and the first one's stop handler
  // then built its blob from the second one's chunks and sent it to the first
  // one's chat, while releasing the second one's microphone. A session now carries
  // its own state, and nothing a later session does can reach an earlier one.
  let current = null;
  // A start that has not finished is state of its own. `current` is only set once
  // the microphone has opened, so a second start inside that window used to open a
  // second microphone and leave the first one with nothing holding it: no bar, no
  // timer, no way to give it back. The grant is not instant even when the answer is
  // an immediate allow, because the runtime still has to bring capture up.
  let pending = null;
  const release = (session) => {
    stopVoiceMeter(session);
    try { session.stream?.getTracks().forEach((track) => track.stop()); } catch (e) { /* already gone */ }
    session.stream = null;
  };
  voiceCapture = {
    async start() {
      // No destination, no recording: a note that cannot be sent anywhere must
      // not open the microphone in the first place.
      const destination = attachmentTarget();
      if (!destination) throw new Error('no conversation to record into');
      // One recording at a time, including the one that is still opening. The
      // second press is refused rather than queued: a queue would start a
      // recording the person is no longer waiting for.
      if (pending || current) throw new Error('a recording is already running');
      const session = { stream: null, recorder: null, chunks: [], startedAt: 0, target: destination, cancelled: false };
      pending = session;
      let acquired;
      try {
        acquired = await microphoneWithin(VOICE_START_TIMEOUT_MS);
      } catch (error) {
        // Cleared here and below, so a refused permission cannot leave the button
        // permanently unable to start anything.
        pending = null;
        throw error;
      }
      pending = null;
      session.stream = acquired;
      if (session.cancelled || !isAttachmentTarget(session.target)) {
        // A grant can arrive after Cancel or after the conversation changed.
        // Release it before constructing a recorder; neither the old chat nor
        // the new one should start recording from this expired request.
        release(session);
        return null;
      }
      try {
        const type = pickType();
        const recorder = new MediaRecorder(acquired, type ? { mimeType: type } : undefined);
        session.recorder = recorder;
        recorder.addEventListener('dataavailable', (event) => {
          if (event.data && event.data.size) session.chunks.push(event.data);
        });
        recorder.start();
        session.startedAt = Date.now();
      } catch (error) {
        // The microphone is already open here. A recorder that cannot be built or
        // started must not leave it open: the person granted capture to an app
        // that would otherwise hold it with no bar to cancel and no way to give it
        // back.
        release(session);
        throw error;
      }
      startVoiceMeter(session);
      current = session;
      return session;
    },
    stop() {
      // The session is taken off `current` before anything asynchronous happens,
      // so the handler below closes over this session and cannot see a later one.
      const session = current;
      current = null;
      if (!session) return Promise.resolve(null);
      const seconds = Math.max(1, Math.round((Date.now() - session.startedAt) / 1000));
      return new Promise((resolve) => {
        const recorder = session.recorder;
        if (!recorder) { release(session); resolve(null); return; }
        const type = recorder.mimeType || 'audio/webm';
        recorder.addEventListener('stop', () => {
          const blob = new Blob(session.chunks, { type });
          session.chunks = [];
          session.recorder = null;
          release(session);
          resolve(blob);
        }, { once: true });
        try { recorder.stop(); } catch (e) { release(session); resolve(null); }
      }).then((blob) => sendVoiceNote(blob, seconds, session.target, session.peaks));
    },
    async cancel() {
      // Cancel leaves nothing behind: the recorder stops, its chunks are dropped,
      // the microphone is released and no file is ever created. A start that is
      // still waiting for the microphone is cancelled too, and its grant is
      // released by start() the moment it arrives - the interface cannot reach
      // that today, because the bar and its cancel control only appear once the
      // grant has resolved, so this is defence for a caller that can.
      const session = current;
      const inFlight = pending;
      current = null;
      if (inFlight) inFlight.cancelled = true;
      if (!session) return;
      try { if (session.recorder && session.recorder.state !== 'inactive') session.recorder.stop(); } catch (e) { /* already stopped */ }
      session.chunks = [];
      session.recorder = null;
      release(session);
    },
    // Whether the chat this recording was bound to is still the live one. The
    // row asks on every repaint, so a person who leaves the chat mid-recording
    // hears about it then rather than at send time.
    destinationCurrent() {
      return !!current && isAttachmentTarget(current.target);
    },
  };
}

// A voice note goes out on the audio path that already exists, as a file the
// review flow would have produced, with the duration the timer showed.
async function sendVoiceNote(blob, seconds, target, peaks) {
  // The attachment path takes a structured destination - the peer, the account,
  // the scope and the loaded chat - and validates it against the live one before
  // it uploads. `textSendView` returns a predicate, not that object: handing it
  // over made every voice note look like a conversation that had changed, so the
  // note was discarded before it ever reached the API.
  if (!blob || !blob.size || !target) return;
  if (!isAttachmentTarget(target)) {
    // Recorded here, sent somewhere else is not a send. The note is dropped and
    // the person is told, rather than arriving in a chat they did not choose.
    toast(t('The conversation changed. The voice note was not sent.'), true);
    return;
  }
  const extension = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
  const file = new File([blob], `voice-${Date.now()}.${extension}`, { type: blob.type || 'audio/webm' });
  pendingAttachment = { target, file, originalDraft: null, sending: false, duration: seconds, silent: false,
    wave: Array.isArray(peaks) && peaks.length ? peaks.slice() : null };
  await sendAttachment();
}

function voiceCapable() {
  // A destination too: a mic drawn where there is nowhere to send to is a dead
  // button, and pressing it would swallow the error that says so.
  return state.status?.caps?.voice === true && !!voiceCapture && voiceInputPresent &&
    !!state.active && !!attachmentTarget();
}

// Read once at boot and on every device change. A device list that cannot be
// read counts as no microphone: the button's promise is that pressing it records.
async function probeVoiceInput() {
  let present = false;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    present = devices.some((device) => device.kind === 'audioinput');
  } catch (e) {
    present = false;
  }
  if (present === voiceInputPresent) return;
  voiceInputPresent = present;
  paintComposerControls();
}

function composerHasContent() {
  return $('#composer').value.trim().length > 0 || !!pendingAttachment;
}

function paintComposerControls() {
  const mic = $('#btn-mic');
  const send = $('#btn-send');
  const bar = $('#voice-bar');
  if (!mic || !send || !bar) return;
  // A recording belongs to the chat it started in. If that chat goes away - a
  // search, a selection, another conversation - the bar closes now and the
  // person is told, rather than the note disappearing silently at send time.
  if (voiceRecording && voiceCapture && typeof voiceCapture.destinationCurrent === 'function' &&
      !voiceCapture.destinationCurrent()) {
    finishVoice(false);
    toast(t('The conversation changed. The recording was discarded.'), true);
    return;
  }
  const recording = !!voiceRecording;
  const capable = voiceCapable();
  const content = composerHasContent();
  bar.hidden = !recording;
  // The row shows what the composer can do before anything is typed: emoji, the
  // mic and Send are all drawn, and Send is disabled rather than hidden while
  // there is nothing to send. The mic is the one control that is absent when the
  // build cannot record, because a mic that records nothing is worse than none.
  mic.hidden = recording || !capable;
  send.hidden = recording;
  const units = messageTextUnits($('#composer').value);
  const over = units > MESSAGE_UNIT_LIMIT;
  // Nothing to send is nothing to send, whether or not this build can record
  // a voice note: the capability decides the mic, not whether an empty
  // composer may be submitted.
  send.disabled = over || !content;
  send.setAttribute('aria-disabled', String(send.disabled));
  // The editor and the rest of the row step aside for the recording bar.
  for (const id of ['#composer', '#btn-plus', '#btn-emoji']) {
    const el = $(id);
    if (el) el.hidden = recording;
  }
  const labels = {
    '#btn-mic': 'Record a voice message',
    '#voice-cancel': 'Cancel recording',
    '#voice-send': 'Send the voice message',
  };
  for (const [id, key] of Object.entries(labels)) {
    const el = $(id);
    if (!el) continue;
    el.title = t(key);
    el.setAttribute('aria-label', t(key));
  }
}

function paintVoiceTimer() {
  const out = $('#voice-time');
  if (!out || !voiceRecording) return;
  const seconds = Math.floor((Date.now() - voiceRecording.startedAt) / 1000);
  out.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

async function startVoice() {
  if (voiceRecording || !voiceCapable()) return;
  try {
    // The destination can change while the permission prompt is open, and a
    // grant that resolves into a different chat must not start a recording: the
    // recorder would run in the chat the person left, with its timer and focus
    // following it there. A discarded grant resolves normally after releasing
    // its own tracks, so it is told apart by its answer rather than by an error.
    if (await voiceCapture.start() === null) return;
  } catch (error) {
    return;
  }
  voiceRecording = { startedAt: Date.now(), tick: setInterval(paintVoiceTimer, 200) };
  $('#voice-time').textContent = '0:00';
  paintComposerControls();
  $('#voice-send').focus();
}

async function finishVoice(send) {
  const recording = voiceRecording;
  if (!recording) return;
  clearInterval(recording.tick);
  voiceRecording = null;
  paintComposerControls();
  try {
    if (send) await voiceCapture.stop();
    else await voiceCapture.cancel();
  } catch (error) {
    // A recorder that cannot stop leaves the row as it was, claiming nothing.
  }
  $('#composer').focus();
}

// updateComposerCount shows the quiet counter only near the limit and marks
// the overflow state the Send handler also refuses.
function updateComposerCount() {
  const box = $('#composer');
  const count = $('#composer-count');
  if (!box || !count) return;
  const units = messageTextUnits(box.value);
  const over = units > MESSAGE_UNIT_LIMIT;
  count.hidden = units < COUNTER_FROM;
  count.classList.toggle('over', over);
  count.textContent = `${units.toLocaleString(dateLocale())} / ${MESSAGE_UNIT_LIMIT.toLocaleString(dateLocale())}`;
  const send = $('#btn-send');
  if (send) {
    send.title = over ? t('Message is too long') : t('Send (Enter)');
  }
  // The row owns the disabled state: it knows both the length limit and whether
  // there is anything to send.
  paintComposerControls();
}

async function sendMessage() {
  const box = $('#composer');
  const raw = box.value;
  const text = raw.trim();
  const peer = state.active;
  const current = textSendView(peer);
  // Editing is not sending. An empty composer during an edit means the caption
  // is being cleared, and saveEdit decides whether this message can be emptied;
  // checking the text here first would leave that clear with no way to ask.
  if (state.editing) {
    if (current && !state.selectMode) await saveEdit();
    return;
  }
  if (!text || !current || state.selectMode) return;
  if (messageTextUnits(text) > MESSAGE_UNIT_LIMIT) { toast(t('Message is too long'), true); return; }
  const replyTo = state.replyTo || 0;
  // The formatting the composer is showing travels with the message, in the
  // same UTF-16 offsets, so what arrives is what was on screen.
  const entities = entitiesForOutgoing(composerFormatEntities(), raw, text);
  // The clear this send may earn belongs to the account, the scope and the
  // draft generation it started under. Captured now, carried into the clear.
  const sendDraft = { account: signedInAccount(), scope: chatMenuScope(), generation: draftGeneration(peer) };
  // The pending local autosave belongs to the text being sent. Letting it fire
  // against the emptied composer would save nothing and schedule an empty
  // server draft - a clear, even if the send is refused.
  cancelDraftSave();
  box.value = '';
  setComposerFormat([]);
  try { localStorage.removeItem(draftKey()); } catch (e) { /* ignore */ }
  // The message replaces the draft on the server as well, but only once the
  // send has actually gone: a refused send keeps the draft for the retry.
  refreshRowPreview(peer);
  box.style.height = 'auto';
  const pending = {
    peer_key: peer,
    reply_to: replyTo,
    msg_id: -Date.now(),
    sender_key: state.status?.self ? `user:${state.status.self.id}` : '',
    ts: Math.floor(Date.now() / 1000),
    text,
    entities: entities.length ? JSON.stringify(entities) : '',
    out: true,
    silent: state.silent === true,
    media_kind: '',
    media_json: '',
  };
  pending.pending = true;
  state.messages.push(pending);
  // Sending puts the reader back on the newest message, so the window follows
  // them there and the bubble is drawn where they will look for it.
  if (state.memTo < state.messages.length - 1) {
    state.pinBottom = true;
    renderMessages();
  } else {
    appendDOM([pending]);
    scrollToLatest();
  }
  try {
    const data = await api('/api/send', {
      method: 'POST',
      body: JSON.stringify({ peer, text, reply_to: replyTo, silent: pending.silent === true, entities }),
    });
    clearServerDraft(peer, sendDraft);
    if (!current()) return;
    const message = data?.message?.peer_key === peer ? data.message : null;
    const dropped = dropLastRow(pending.msg_id);
    state.messages = state.messages.filter((m) => m.msg_id !== pending.msg_id);
    let tail;
    if (message) {
      tail = message;
    } else {
      // The core says the message went but had no copy to hand back. Keep the
      // bubble where it is and stop calling it pending; the copy that arrives
      // later takes its place.
      pending.pending = false;
      pending.local = true;
      tail = pending;
    }
    state.messages.push(tail);
    if (dropped) {
      state.msgCtx = ctxBefore(state.messages.length - 1);
      appendDOM([tail]);
      scrollToLatest();
    } else {
      state.pinBottom = true;
      renderMessages();
    }
    if ((state.replyTo || 0) === replyTo) {
      state.replyTo = null;
      $('#reply-bar').hidden = true;
    }
    touchDialog(peer, message);
  } catch (err) {
    if (!current()) return;
    // The bubble stays where the user put it and says it did not go. Nothing
    // else is asked to explain it, and nothing tells them to reopen a chat.
    pending.pending = false;
    pending.failed = true;
    pending.error = err.message;
    replaceRow(pending);
  }
}

// retrySend puts a failed message on the wire again, in place.
async function retrySend(id) {
  const row = state.messages.find((m) => m.msg_id === id);
  if (!row?.failed) return;
  const peer = row.peer_key;
  const current = textSendView(peer);
  if (!current) return;
  const sendDraft = { account: signedInAccount(), scope: chatMenuScope(), generation: draftGeneration(peer) };
  row.failed = false;
  row.pending = true;
  replaceRow(row);
  try {
    const data = await api('/api/send', {
      method: 'POST',
      body: JSON.stringify({ peer, text: row.text, reply_to: row.reply_to || 0, silent: row.silent === true, entities: parseComposerEntities(row.entities) }),
    });
    clearServerDraft(peer, sendDraft);
    if (!current()) return;
    const message = data?.message?.peer_key === peer ? data.message : null;
    const dropped = dropLastRow(row.msg_id);
    state.messages = state.messages.filter((m) => m.msg_id !== row.msg_id);
    row.pending = false;
    row.local = !message;
    const tail = message || row;
    state.messages.push(tail);
    if (dropped) {
      state.msgCtx = ctxBefore(state.messages.length - 1);
      appendDOM([tail]);
      scrollToLatest();
    } else {
      renderMessages();
    }
    touchDialog(peer, message);
  } catch (err) {
    if (!current()) return;
    row.pending = false;
    row.failed = true;
    replaceRow(row);
  }
}

// A pending preview can outlive the local placeholder. It is not a
// Telegram ordering, replay or read cursor, even in an older snapshot.
function telegramCursor(id) {
  return Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : 0;
}

function touchDialog(key, msg) {
  const row = state.dialogs.find((d) => d.peer.key === key);
  if (row && msg) {
    row.last = msg;
    if (telegramCursor(msg.msg_id)) {
      row.dialog.top_message = Math.max(telegramCursor(row.dialog.top_message), msg.msg_id);
    }
    row.dialog.order_ts = msg.ts;
    state.dialogs.sort((a, b) => (b.dialog.pinned - a.dialog.pinned) || (b.dialog.order_ts - a.dialog.order_ts));
    renderDialogs();
  }
}

// A file picker selection is not permission to send. Bind it to the account
// and conversation that opened the picker, and wait for an explicit send.
let attachmentPicker = null;
let audioPicker = null;
let attachmentPickRequest = 0;
let pendingAttachment = null;
let attachmentReplacement = null;
let attachmentPreviewURL = '';

function isAudioFile(file) {
  return file?.size <= SINGLE_UPLOAD && /^audio\//i.test(file?.type || '');
}

// A locally picked file is previewed through a browser-generated blob: URL.
// Blob URLs never contain HTML metacharacters, so removing them changes
// nothing at runtime and keeps the value from being read as markup when it is
// assigned to a media element's src.
function attachmentObjectURL(file) {
  return URL.createObjectURL(file).replace(/[<>"']/g, '');
}

// Read the track length locally before upload so the audio attribute Telegram
// receives carries a real duration. A file that cannot report one still sends.
function audioDuration(file) {
  return new Promise(resolve => {
    if (!isAudioFile(file)) { resolve(0); return; }
    let url = '';
    let done = false;
    const audio = document.createElement('audio');
    const finish = seconds => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { audio.removeAttribute('src'); audio.load(); } catch (_) { /* ignore */ }
      if (url) URL.revokeObjectURL(url);
      resolve(Number.isFinite(seconds) && seconds > 0 ? Math.min(86400, Math.round(seconds)) : 0);
    };
    const timer = setTimeout(() => finish(0), 1500);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => finish(audio.duration), { once: true });
    audio.addEventListener('error', () => finish(0), { once: true });
    try {
      url = attachmentObjectURL(file);
      audio.src = url;
    } catch (_) { finish(0); }
  });
}

async function reviewPickedFile(file, target) {
  if (!file || state.selectMode) return;
  const request = ++attachmentPickRequest;
  if (!isAttachmentTarget(target)) {
    toast(t('The conversation changed. Select the file again.'), true);
    return;
  }
  const duration = isAudioFile(file) ? await audioDuration(file) : 0;
  // A newer pick or a closed review supersedes this one while metadata loads.
  if (request !== attachmentPickRequest || !isAttachmentTarget(target)) return;
  reviewAttachment(file, target, { duration });
}

function clearAttachmentPreview() {
  $('#attachment-preview').replaceChildren();
  if (attachmentPreviewURL) URL.revokeObjectURL(attachmentPreviewURL);
  attachmentPreviewURL = '';
}

function readableAttachmentSize(bytes) {
  const [unit, divisor] = bytes >= 1e9 ? ['gigabyte', 1e9] : bytes >= 1e6 ? ['megabyte', 1e6]
    : bytes >= 1e3 ? ['kilobyte', 1e3] : ['byte', 1];
  return new Intl.NumberFormat(dateLocale(), {
    style: 'unit', unit, maximumFractionDigits: bytes >= 1e9 ? 3 : 1,
  }).format(bytes / divisor);
}

function renderAttachmentFile(file) {
  clearAttachmentPreview();
  const preview = $('#attachment-preview');
  const audio = isAudioFile(file);
  $('#attachment-title').textContent = t(audio ? 'Review audio' : 'Review attachment');
  $('#attachment-choose').textContent = t(file ? 'Replace file' : 'Add file');
  $('#attachment-filename').textContent = file?.name || t('No file selected');
  $('#attachment-remove').hidden = !file;
  if (!file) {
    $('#attachment-details').textContent = t('Choose a file to review it before sending.');
    return;
  }

  $('#attachment-details').textContent = readableAttachmentSize(file.size);

  // Unsupported files still get a tile. Never render active document formats
  // such as SVG or HTML, and never upload anything to display a preview.
  const showFileIcon = () => {
    preview.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h4M9 13h6m-6 4h6"/></svg>';
  };
  const raster = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);
  const video = new Set(['video/mp4', 'video/webm', 'video/ogg']);
  const mime = file.type.toLowerCase();
  if (file.size > SINGLE_UPLOAD) {
    $('#attachment-details').textContent += ' · ' + t('Large attachments are sent as files.');
    showFileIcon();
    return;
  }
  if (!raster.has(mime) && !video.has(mime)) {
    showFileIcon();
    return;
  }
  const media = document.createElement(raster.has(mime) ? 'img' : 'video');
  if (media.tagName === 'IMG') {
    media.alt = '';
  } else {
    media.preload = 'metadata';
    media.muted = true;
    media.playsInline = true;
  }
  const url = attachmentObjectURL(file);
  attachmentPreviewURL = url;
  media.addEventListener('error', () => {
    if (attachmentPreviewURL !== url) return;
    clearAttachmentPreview();
    showFileIcon();
  }, { once: true });
  media.src = url;
  preview.append(media);
}

// Clipboard screenshots use the same review and account binding as picked files.
function reviewPastedImage(event) {
  const targetElement = event.target;
  const composer = $('#composer');
  if (targetElement !== composer && !$('#messages').contains(targetElement)) return;
  const target = attachmentTarget();
  if (!target || !$('#app').classList.contains('reading') || pendingAttachment || !event.clipboardData) return;
  const files = [...event.clipboardData.files];
  if (!files.length) return; // ordinary text, emoji and URLs paste normally
  const image = files[0];
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'].includes(image.type.toLowerCase())) return;
  event.preventDefault();
  if (files.length !== 1) {
    toast(t('Paste one image at a time.'), true);
    return;
  }
  if (!image.size) return;
  reviewAttachment(image, target);
}

// WebView2 must not navigate to dropped files. Drop into the active
// conversation to open the same review as the file picker.
function bindAttachmentDrop() {
  const pane = $('#chat-pane');
  let dragTarget = null;
  const isFileDrag = event => event.dataTransfer?.types.includes('Files') || event.dataTransfer?.files.length;
  const clearCue = () => pane.removeAttribute('data-file-drop');
  const endDrag = () => {
    dragTarget = null;
    clearCue();
  };
  const targetFor = event => {
    if (!(event.target instanceof Element) || !pane.contains(event.target) ||
        !event.target.closest('#messages, .composer') || pendingAttachment ||
        !$('#app').classList.contains('reading')) return null;
    return attachmentTarget();
  };
  window.addEventListener('dragover', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    const candidate = targetFor(event);
    // Pin the chat that shows the first drop cue. A new chat can redraw
    // beneath a pointer that is still holding the original file.
    if (candidate && !dragTarget) dragTarget = candidate;
    const accepted = candidate && isAttachmentTarget(dragTarget);
    event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
    if (accepted) {
      if (!pane.hasAttribute('data-file-drop')) pane.dataset.fileDrop = t('Drop a file to review');
    } else clearCue();
  });
  window.addEventListener('drop', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    const candidate = targetFor(event);
    const intended = dragTarget;
    endDrag();
    if (!candidate || !intended) return;
    if (!isAttachmentTarget(intended)) {
      toast(t('The conversation changed. Select the file again.'), true);
      return;
    }
    const files = event.dataTransfer.files;
    if (files.length !== 1) {
      if (files.length) toast(t('Drop one file at a time.'), true);
      return;
    }
    reviewAttachment(files[0], intended);
  });
  window.addEventListener('dragend', endDrag);
  window.addEventListener('dragleave', event => {
    if (event.relatedTarget) return;
    clearCue();
    // A removed row can generate dragleave with no related target while
    // the pointer is still inside. Only leaving the viewport ends this drag.
    if (event.clientX <= 0 || event.clientY <= 0 ||
        event.clientX >= innerWidth || event.clientY >= innerHeight) endDrag();
  });
  window.addEventListener('blur', clearCue);
}

function bindAttachmentPreview() {
  const picker = $('#attachment-replace-input');
  $('#attachment-choose').addEventListener('click', () => {
    const draft = pendingAttachment;
    if (!draft || draft.sending || !isAttachmentTarget(draft.target)) return;
    attachmentReplacement = draft;
    picker.click();
  });
  picker.addEventListener('cancel', () => { attachmentReplacement = null; });
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    const draft = attachmentReplacement;
    attachmentReplacement = null;
    picker.value = '';
    if (!file || !draft || pendingAttachment !== draft || draft.sending || !isAttachmentTarget(draft.target)) return;
    if (file.size > MAX_LARGE_UPLOAD) {
      $('#attachment-error').textContent = t('This file is too large for Uno.');
      return;
    }
    draft.file = file;
    $('#attachment-error').textContent = '';
    renderAttachmentFile(file);
    setAttachmentBusy(false);
  });
  $('#attachment-remove').addEventListener('click', () => {
    const draft = pendingAttachment;
    if (!draft || draft.sending || !isAttachmentTarget(draft.target)) return;
    draft.file = null;
    $('#attachment-error').textContent = '';
    renderAttachmentFile(null);
    setAttachmentBusy(false);
    $('#attachment-choose').focus();
  });
}

function attachmentTarget() {
  const account = state.status?.self?.id;
  if (accountView.changing || state.status?.state !== 'ready' || !account || !state.active ||
      state.searchTarget || state.selectMode) return null;
  return { peer: state.active, account: String(account), scope: accountView.snapshot?.scope || '', chatLoad: state.chatLoad };
}

function isAttachmentTarget(target) {
  const current = attachmentTarget();
  return current && target && current.peer === target.peer &&
    current.account === target.account && current.scope === target.scope && current.chatLoad === target.chatLoad;
}

function showAttachmentTransfer(label, percent = null) {
  const stage = $('#attachment-stage');
  const meter = $('#attachment-progress');
  $('#attachment-transfer').hidden = !label;
  if (stage.textContent !== label) stage.textContent = label;
  $('#attachment-percent').textContent = percent === null ? '' : percent + '%';
  if (percent === null) meter.removeAttribute('value');
  else meter.value = percent;
}

function discardAttachment() {
  if (pendingAttachment?.preparingLarge) cancelLargeStage(pendingAttachment);
  showAttachmentTransfer('');
  $('#chat-pane').removeAttribute('data-file-drop');
  ++attachmentPickRequest;
  attachmentPicker = null;
  audioPicker = null;
  attachmentReplacement = null;
  pendingAttachment = null;
  clearAttachmentPreview();
  $('#attachment-details').textContent = '';
  const dialog = $('#attachment-review');
  if (dialog.open) dialog.close();
  $('#attachment-caption').value = '';
  $('#attachment-filename').textContent = '';
  $('#attachment-destination').textContent = '';
  $('#attachment-error').textContent = '';
}

function reviewAttachment(file, target, { duration = 0 } = {}) {
  if (!file || state.selectMode) return;
  if (!isAttachmentTarget(target)) {
    toast(t('The conversation changed. Select the file again.'), true);
    return;
  }
  if (file.size > MAX_LARGE_UPLOAD) {
    toast(t('This file is too large for Uno.'), true);
    return;
  }
  const originalDraft = $('#composer').value;
  const seconds = Number.isFinite(duration) && duration > 0 ? Math.min(86400, Math.round(duration)) : 0;
  // The mode is read when the file is picked, so the review and the send
  // agree with what the composer showed at the time.
  pendingAttachment = { target, file, originalDraft, sending: false, duration: seconds, silent: state.silent === true };
  $('#attachment-caption').value = originalDraft;
  renderAttachmentFile(file);
  $('#attachment-destination').textContent = peerTitle(peerOf(target.peer), target.peer);
  $('#attachment-error').textContent = '';
  $('#attachment-review').showModal();
  setAttachmentBusy(false);
}

function setAttachmentBusy(sending) {
  if (!sending) showAttachmentTransfer('');
  $('#attachment-caption').disabled = sending;
  $('#attachment-cancel').disabled = sending && !pendingAttachment?.preparingLarge;
  $('#attachment-choose').disabled = sending;
  $('#attachment-remove').disabled = sending;
  const submit = $('#attachment-send');
  submit.disabled = sending || !pendingAttachment?.file;
  const audio = isAudioFile(pendingAttachment?.file);
  submit.textContent = t(audio ? (sending ? 'Sending audio…' : 'Send audio')
    : (sending ? 'Sending file…' : 'Send file'));
}

async function postLargeUpload(action, body, onUploadProgress) {
  // The core allows 15s for authorization and 2h for the full transfer.
  // Bound each local step separately, leaving room for the final reply.
  const deadlineMs = action === 'send' ? 2 * 60 * 60 * 1000 + 30000 : 60000;
  const controller = useBridge() ? null : new AbortController();
  const timer = controller && setTimeout(() => controller.abort(), deadlineMs);
  try {
    return await api('/api/large-upload/' + action, {
      method: 'POST', body: JSON.stringify(body), onUploadProgress,
      ...(controller ? { signal: controller.signal } : { deadlineMs }),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function cancelLargeStage(draft) {
  const id = draft.stageID;
  if (!id || draft.stageCancel) return;
  const sameOwner = () => {
    const scope = accountView.snapshot?.scope || '';
    return !accountView.changing && draft.target.scope === scope &&
      (Boolean(scope) || String(state.status?.self?.id || '') === draft.target.account);
  };
  // The close button and the stopped preparation can both reach this point.
  // Keep the token until the core acknowledges the same local discard.
  draft.stageCancel = (async () => {
    for (let retries = 0; retries <= 2 && sameOwner(); retries++) {
      try {
        const result = await postLargeUpload('cancel', { id });
        if (result?.ok === true && draft.stageID === id) draft.stageID = '';
        if (result?.ok === true || (result?.in_progress === true && draft.submittedLarge)) return;
        break;
      } catch (err) {
        if (err?.code !== 'upload_cancel_busy' || err.status !== 503 || retries === 2) break;
        // Only the idempotent local discard can retry, never submit to Telegram.
        await new Promise(resolve => setTimeout(resolve, 100 * (retries + 1)));
      }
    }
    if (sameOwner()) toast(t('Uno couldn’t confirm attachment cleanup. Quitting Uno clears its temporary file.'), true);
  })();
}

async function sendLargeAttachment(draft, caption, { beforeUpload, onUploadProgress }) {
  try {
    beforeUpload();
    const created = await postLargeUpload('begin', {
      peer: draft.target.peer, name: draft.file.name, mime: draft.file.type, caption, size: draft.file.size,
    });
    if (!/^[a-f0-9]{32}$/.test(created?.id || '')) throw new Error('invalid staging reply');
    draft.stageID = created.id;
    draft.stageCancel = null;
    const chunk = created.chunk_bytes;
    if (!Number.isSafeInteger(chunk) || chunk !== MAX_UPLOAD_CHUNK) throw new Error('invalid attachment chunk size');
    beforeUpload();
    const preparing = t('Preparing the file on this device uses disk space. Close to cancel without sending.');
    showAttachmentTransfer(preparing, 0);
    for (let offset = 0; offset < draft.file.size; ) {
      beforeUpload();
      const end = Math.min(draft.file.size, offset + chunk);
      const data_b64 = await fileToBase64(draft.file.slice(offset, end));
      beforeUpload();
      const response = await postLargeUpload('chunk', { id: created.id, offset, data_b64 });
      beforeUpload();
      if (response?.received !== end) throw new Error('invalid staged attachment offset');
      offset = end;
      showAttachmentTransfer(preparing, Math.min(99, Math.floor(offset * 100 / draft.file.size)));
    }
    beforeUpload();
    draft.preparingLarge = false;
    draft.submittedLarge = true; // a missing reply from here does not prove non-delivery
    setAttachmentBusy(true);
    showAttachmentTransfer(t('Uploading file…'));
    const sent = await postLargeUpload('send', { id: created.id }, onUploadProgress);
    // Empty/malformed success responses are not send receipts. Both real
    // messages and local stand-ins carry the approved peer and a positive id.
    const message = sent?.message;
    if (message?.peer_key !== draft.target.peer || !Number.isSafeInteger(message.msg_id) || message.msg_id <= 0) {
      throw requestError('Invalid upload receipt', { code: 'upload_stage_unconfirmed' }, 502);
    }
    draft.stageID = '';
    return sent;
  } finally {
    // Cleanup only drops an unsubmitted stage; it never cancels an
    // outstanding Telegram send or retries an unconfirmed final request.
    cancelLargeStage(draft);
  }
}

async function sendAttachment() {
  const draft = pendingAttachment;
  if (!draft?.file || draft.sending) return;
  if (!isAttachmentTarget(draft.target)) {
    discardAttachment();
    toast(t('The conversation changed. Select the file again.'), true);
    return;
  }
  const audio = isAudioFile(draft.file);
  const form = new FormData();
  form.append('peer', draft.target.peer);
  form.append('caption', $('#attachment-caption').value.trim());
  form.append('file', draft.file);
  form.append('silent', draft.silent === true ? '1' : '0');
  if (audio) {
    form.append('audio', '1');
    form.append('duration', String(draft.duration || 0));
    // The envelope the recording measured, in the form Telegram carries it, so
    // the other side draws the shape that was actually recorded.
    const envelope = voiceWaveformField(draft.wave);
    if (envelope) form.append('waveform', envelope);
  }
  const large = draft.file.size > SINGLE_UPLOAD;
  draft.preparingLarge = large;
  draft.submittedLarge = false;
  draft.sending = true;
  setAttachmentBusy(true);
  showAttachmentTransfer(t(large ? 'Checking the Telegram upload limit…'
    : audio ? (useBridge() && draft.target.scope ? 'Preparing audio…' : 'Sending audio…')
      : (useBridge() && draft.target.scope ? 'Preparing file…' : 'Sending file…')));
  let acknowledged = -1;
  let confirming = false;
  $('#attachment-error').textContent = '';
  try {
    const transfer = {
      onUploadProgress({ stage, acked, total }) {
        if (pendingAttachment !== draft || !draft.sending || !isAttachmentTarget(draft.target) || confirming ||
            !Number.isSafeInteger(total) || total !== draft.file.size || total <= 0 || total > MAX_LARGE_UPLOAD ||
            !Number.isSafeInteger(acked) || acked < 0 || acked > total) return;
        // Byte acknowledgements are not send receipts. Only the final response
        // can close the dialog, clear the draft or report a failed send.
        if (stage === 'confirming' && acked === total) {
          confirming = true;
          showAttachmentTransfer(t('Confirming send…'));
        } else if (stage === 'uploading' && acked > acknowledged) {
          acknowledged = acked;
          showAttachmentTransfer(t(audio ? 'Uploading audio…' : 'Uploading file…'), Math.min(99, Math.floor(acked * 100 / total)));
        }
      },
      beforeUpload() {
        if (pendingAttachment !== draft || !isAttachmentTarget(draft.target)) {
          throw new Error('attachment review expired before upload');
        }
      },
    };
    const data = large
      ? await sendLargeAttachment(draft, $('#attachment-caption').value.trim(), transfer)
      : await api('/api/upload', { method: 'POST', body: form, ...transfer });
    if (pendingAttachment !== draft) return;
    if (!isAttachmentTarget(draft.target)) { discardAttachment(); return; }
    if ($('#composer').value === draft.originalDraft) {
      $('#composer').value = '';
      saveDraft();
    }
    if (draft.wave && data?.message) saveVoiceWave(data.message.peer_key, data.message.msg_id, draft.wave);
    discardAttachment();
    if (data?.message) appendMessage(data.message);
  } catch (err) {
    if (pendingAttachment !== draft) return;
    if (!isAttachmentTarget(draft.target)) { discardAttachment(); return; }
    draft.sending = false;
    draft.preparingLarge = false;
    setAttachmentBusy(false);
    // Only an explicit pre-send failure proves non-delivery. A gateway
    // error can arrive after Telegram accepted a message. Never auto-retry.
    if (err?.code === 'upload_wait' && err.notSent && err.retryAfter) {
      $('#attachment-error').textContent = t('Telegram asks you to wait {seconds} seconds before trying again. The file wasn’t sent.')
        .replace('{seconds}', new Intl.NumberFormat(dateLocale()).format(err.retryAfter));
      return;
    }
    if (err?.code === 'upload_size_limit' && err.notSent && err.limitBytes) {
      const size = readableAttachmentSize(err.limitBytes);
      $('#attachment-error').textContent = t('This file exceeds this account’s limit of {size}. It wasn’t sent.').replace('{size}', size);
      return;
    }
    const named = err?.code === 'upload_limit_unverified' && err.notSent
      ? 'Could not verify Telegram’s upload limit. The file wasn’t sent.'
      : err?.status === 503 && err.code === 'upload_busy' && err.notSent
        ? 'Uno is busy. The file wasn’t sent. Try again in a moment.'
      : err?.status === 503 && err.code === 'upload_offline' && err.notSent
        ? 'Uno isn’t connected to Telegram. The file wasn’t sent.'
        : err?.status === 502 && err.code === 'upload_not_submitted' && err.notSent
          ? 'Uno couldn’t finish uploading this file. It wasn’t sent to the chat.'
          : err?.code === 'file_read_failed'
            ? 'Uno couldn’t read this file. Select it again.'
            : large && (!draft.submittedLarge || err?.notSent)
              ? 'Uno couldn’t prepare this file. It wasn’t sent. Check available space and try again.'
              : '';
    // Anything else used to become one sentence that named nothing, which threw
    // away the only part that says what went wrong. Keep the sentence, and put
    // the code in it so the next occurrence identifies itself.
    const reason = err?.code || (err?.status ? `status ${err.status}` : '');
    // The code is a machine token, so it stays as it is in every language and
    // the sentence around it is a template: an Arabic reader must not be handed
    // the one English sentence in the interface that says their file failed.
    const message = named ? t(named) : (reason
      ? t('Could not confirm the upload ({code}). Check the chat before trying again.').replace('{code}', reason)
      : t('Could not confirm the upload. Check the chat before trying again.'));
    console.warn('uno: upload failed', { status: err?.status, code: err?.code });
    $('#attachment-error').textContent = message;
  }
}

/* ---------- search ---------- */

let searchReturn = null;
let restoringSearchLauncher = false;

/* Cached-search filters. `SearchHit` already carries media_kind, sender_key and
   title, so every filter here narrows rows the palette already has: no new
   endpoint, no extra request. The core caps a search at 40 rows, so a filter
   can only narrow the newest 40 matches — and the palette says that out loud
   instead of presenting a narrowed list as the whole answer. */
const SEARCH_FILTERS = [['all', 'All'], ['photo', 'Photos'], ['video', 'Videos'],
  ['audio', 'Audio'], ['file', 'Files'], ['link', 'Links']];
const SEARCH_MEDIA = {
  photo: ['photo'],
  video: ['video', 'round', 'gif'],
  audio: ['voice', 'audio'],
  file: ['file'],
  link: ['page'],
};
function searchFilterMatches(hit, filter) {
  const kinds = SEARCH_MEDIA[filter];
  return !kinds || kinds.includes(hit.media_kind);
}
function searchFilterLabel() {
  const found = SEARCH_FILTERS.find(([id]) => id === state.searchFilter);
  return found ? t(found[1]) : t('All');
}

/* Sender and date narrowing. `SearchHit` carries sender_key, out and ts, so
   these narrow the same rows the attachment chips do: no new endpoint and no
   extra request. The sender chips are built from the senders present in the
   window rather than from a member list, because a search returns matches and
   not the people who wrote them. */
const SEARCH_WINDOWS = [[0, 'Any time'], [1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days']];
const SEARCH_SENDER_LIMIT = 6;

function searchHitSender(hit) {
  return hit.out ? 'me' : (hit.sender_key || '');
}
/* Who wrote a match. The hit's own title is the chat, never the sender, so it
   is not a fallback here: a group whose member has no peer loaded would
   otherwise have that member's message attributed to the group. When the
   sender is not loaded the key still says which account wrote it, so the
   identity survives and only the name is missing. */
const SEARCH_SENDER_KINDS = { user: 'User', channel: 'Channel', chat: 'Chat' };

function searchSenderParts(key) {
  const m = /^(user|channel|chat):(\d+)$/.exec(key || '');
  return m ? { kind: m[1], id: m[2] } : null;
}
function searchSenderName(hit) {
  if (hit.out) return t('You');
  const key = hit.sender_key || '';
  if (!key) return t('Unknown sender');
  const peer = peerOf(key);
  const title = peer && !isDeletedPeer(peer) ? String(peer.title || '').trim() : '';
  if (title) return title;
  const parts = searchSenderParts(key);
  if (parts) return `${t(SEARCH_SENDER_KINDS[parts.kind])} ${parts.id}`;
  return t('Unknown sender');
}
/* A username is what Telegram itself uses to tell two people with the same
   display name apart. Where there is none, the account id does the same job
   without inventing a name. */
function searchSenderHint(hit) {
  const peer = peerOf(hit.sender_key);
  if (peer && peer.username) return '@' + peer.username;
  const parts = searchSenderParts(hit.sender_key);
  return parts ? '#' + parts.id : '';
}
function searchSenderLabel(entry) {
  if (!entry) return '';
  // The hint is only shown where it separates two people who would otherwise
  // read the same; a lone sender keeps the plain name the rest of the window
  // shows.
  return entry.shared && entry.hint ? `${entry.name} ${entry.hint}` : entry.name;
}
/* One entry per sender among these hits, with a hint added only where two
   senders share a name, so the chips and the rows can be told apart. */
function searchSenderIndex(hits) {
  const index = new Map();
  for (const hit of hits) {
    const id = searchHitSender(hit);
    if (!index.has(id)) {
      index.set(id, { id, name: searchSenderName(hit), hint: searchSenderHint(hit) });
    }
  }
  const byName = new Map();
  for (const entry of index.values()) {
    if (entry.id === 'me') continue;
    const list = byName.get(entry.name) || [];
    list.push(entry);
    byName.set(entry.name, list);
  }
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    for (const entry of list) {
      entry.shared = true;
      if (entry.hint) continue;
      const parts = searchSenderParts(entry.id);
      entry.hint = parts ? '#' + parts.id : entry.id;
    }
  }
  return index;
}
let searchSenderByID = new Map();
function searchWindowStart(days) {
  if (!days) return 0;
  // Calendar days, so Today starts at local midnight rather than 24 hours ago.
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - (days - 1) * 86400000;
}
function searchWindowMatches(hit) {
  const start = searchWindowStart(state.searchDays);
  return !start || hit.ts * 1000 >= start;
}
function searchNarrowMatches(hit) {
  if (state.searchSender && searchHitSender(hit) !== state.searchSender) return false;
  return searchWindowMatches(hit);
}
function searchWindowLabel() {
  const found = SEARCH_WINDOWS.find(([days]) => days === state.searchDays);
  return found ? t(found[1]) : t('Any time');
}
/* The chosen sender is remembered with the label it had when it was chosen.
   A new query can return nothing from them, and the chip still has to be there
   to be taken back: a filter that hides the results and itself is a trap. */
function searchSelectedSender(view) {
  if (!state.searchSender) return null;
  const known = searchSenderByID.get(state.searchSender) || state.searchSenderEntry;
  if (known) return known;
  const hit = view && view.hits.find((h) => searchHitSender(h) === state.searchSender);
  return hit ? { id: state.searchSender, name: searchSenderName(hit), hint: searchSenderHint(hit) } : null;
}
function searchSelectedSenderName(view) {
  const entry = searchSelectedSender(view);
  return entry ? searchSenderLabel(entry) : '';
}
/* A match can come from someone other than the chat it sits in. Once the
   palette can narrow by sender, a row that only names the chat hides who
   actually wrote it, and reads as if the chat itself had spoken. The row says
   which is which: the chat in the title, the sender on a line that starts with
   From. */
function searchRowSender(hit) {
  if (hit.out || !hit.sender_key || hit.sender_key === hit.peer_key) return '';
  const entry = searchSenderByID.get(searchHitSender(hit));
  const name = entry ? searchSenderLabel(entry) : searchSenderName(hit);
  if (!name) return '';
  return `<div class="hit-meta">${esc(t('From'))} ${esc(name)}</div>`;
}
function clearSearchNarrow() {
  for (const sel of ['#palette-senders', '#palette-dates']) {
    const bar = $(sel);
    if (!bar) continue;
    bar.hidden = true;
    bar.replaceChildren();
  }
}
function renderSearchNarrow(view) {
  const senders = $('#palette-senders');
  const dates = $('#palette-dates');
  if (!senders || !dates) return;
  if (state.forwardID || !view || !searchSnapshotCurrent(view) || view.phase !== 'ready') {
    clearSearchNarrow();
    return;
  }
  // Who wrote the rows the attachment chips and the date leave. A sender that
  // is currently chosen stays on the row even when its own rows are gone, so
  // the choice can always be taken back.
  const counts = new Map();
  for (const hit of view.hits) {
    if (!searchFilterMatches(hit, state.searchFilter) || !searchWindowMatches(hit)) continue;
    const id = searchHitSender(hit);
    const known = searchSenderByID.get(id);
    const entry = counts.get(id) || {
      id, name: known ? known.name : searchSenderName(hit),
      hint: known ? known.hint : searchSenderHint(hit),
      shared: known ? !!known.shared : false, n: 0,
    };
    entry.n++;
    counts.set(id, entry);
  }
  if (state.searchSender && !counts.has(state.searchSender)) {
    const chosen = searchSelectedSender(view);
    if (chosen) counts.set(state.searchSender, { ...chosen, n: 0 });
  }
  const list = [...counts.values()]
    .sort((a, b) => (b.id === state.searchSender) - (a.id === state.searchSender) || b.n - a.n)
    .slice(0, SEARCH_SENDER_LIMIT);
  // One sender is not a choice, so the row appears only once there is a second
  // name to pick - or once one has been picked and has to be takeable back.
  const showSenders = list.length >= 2 || !!state.searchSender;
  senders.hidden = !showSenders;
  senders.innerHTML = !showSenders ? '' : list.map((s) =>
    `<button type="button" class="palette-chip" data-sender="${esc(s.id)}" aria-pressed="${s.id === state.searchSender}">` +
    `${esc(searchSenderLabel(s))} <span class="palette-chip-count">${s.n}</span></button>`).join('');
  dates.hidden = false;
  dates.innerHTML = SEARCH_WINDOWS.map(([days, label]) =>
    `<button type="button" class="palette-chip" data-window="${days}" aria-pressed="${days === state.searchDays}">` +
    `${esc(t(label))}</button>`).join('');
  $$('.palette-chip', senders).forEach((chip) => chip.addEventListener('click', () => {
    const id = chip.dataset.sender;
    const chosen = counts.get(id) || null;
    state.searchSender = state.searchSender === id ? '' : id;
    state.searchSenderEntry = state.searchSender && chosen ? { ...chosen } : null;
    renderSearchResults();
    $('#palette-senders').querySelector(`[data-sender="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }));
  $$('.palette-chip', dates).forEach((chip) => chip.addEventListener('click', () => {
    const days = Number(chip.dataset.window);
    if (days === state.searchDays) return;
    state.searchDays = days;
    renderSearchResults();
    $('#palette-dates').querySelector(`[data-window="${days}"]`)?.focus({ preventScroll: true });
  }));
}
function renderSearchFilters() {
  const bar = $('#palette-filters');
  if (!bar) return;
  // The forward picker reuses this overlay to choose a chat. An attachment
  // filter means nothing there, so the control leaves rather than sitting
  // above a list it cannot apply.
  if (state.forwardID) {
    bar.hidden = true;
    bar.replaceChildren();
    clearSearchNarrow();
    // The scopes are the same choice as the filters: "Public Telegram" in a
    // picker whose job is to choose a destination would replace the
    // destinations with directory rows that open a peer instead of forwarding
    // to it, and "My chats" would clear the list. Both leave with the filters.
    const scopes = $('#palette-scopes');
    if (scopes) scopes.hidden = true;
    const note = $('#palette-note');
    if (note) { note.textContent = ''; note.hidden = true; }
    return;
  }
  const scopes = $('#palette-scopes');
  if (scopes) scopes.hidden = false;
  bar.hidden = false;
  bar.innerHTML = SEARCH_FILTERS.map(([id, label]) =>
    `<button type="button" class="palette-chip" data-filter="${id}" aria-pressed="${state.searchFilter === id}">` +
    `${esc(t(label))}</button>`).join('');
  $$('.palette-chip', bar).forEach((chip) => chip.addEventListener('click', () => {
    const id = chip.dataset.filter;
    if (id === state.searchFilter) return;
    state.searchFilter = id;
    // Re-rendering replaces the bar, so the keyboard has to be handed to the
    // chip that took over this one rather than to the node that just left.
    renderSearchFilters();
    renderSearchResults();
    bar.querySelector(`[data-filter="${id}"]`)?.focus({ preventScroll: true });
  }));
}
function searchSnapshotCurrent(view) {
  return !!view && state.searchSnapshot === view && state.searchRequest === view.request &&
    !$('#overlay').hidden && !state.forwardID && !accountView.changing &&
    view.query === $('#palette-input').value && view.peer === state.searchPeer &&
    view.account === signedInAccount() && view.scope === chatMenuScope() &&
    (!view.peer || (view.peer === state.active && view.chatLoad === state.chatLoad));
}

function beginSearch(query) {
  // A sender chosen in one account or one palette scope does not carry into
  // another: the ids mean different people there, so the filter starts clean.
  // The scope is the account plus the chat the palette searches in, which is
  // what a search actually ranges over; the account-scope string the menu uses
  // can still be settling right after the window opens, and resetting a filter
  // the person just chose because of that would be worse than the stale id.
  const previous = state.searchSnapshot;
  if (previous && (previous.account !== signedInAccount() || previous.peer !== state.searchPeer)) {
    state.searchSender = '';
    state.searchSenderEntry = null;
    state.searchDays = 0;
  }
  // Retire the previous snapshot immediately, including during the debounce.
  // A media chip can re-filter a completed snapshot, never give old hits a
  // new request identity or read data while their replacement is pending.
  const view = {
    request: ++state.searchRequest, query, peer: state.searchPeer,
    account: signedInAccount(), scope: chatMenuScope(), chatLoad: state.chatLoad,
    phase: 'pending', hits: [], full: false,
  };
  state.searchSnapshot = view;
  renderSearchResults();
  return view;
}

function renderSearchResults() {
  if (state.searchScope !== 'local') return; // The remote views own the box.
  const box = $('#palette-results');
  const count = $('#palette-count');
  const view = state.searchSnapshot;
  box.replaceChildren();
  count.textContent = '';
  if (!searchSnapshotCurrent(view) || !view.query.trim()) { clearSearchNarrow(); return; }
  searchSenderByID = searchSenderIndex(view.hits);
  renderSearchNarrow(view);
  const status = (label) => {
    box.innerHTML = `<div class="hit-empty" role="status">${esc(t(label))}</div>`;
  };
  if (view.phase === 'pending') {
    status('Searching cached messages…');
    return;
  }
  if (view.phase === 'failed') {
    status('Could not search cached messages. Try again.');
    return;
  }
  if (!view.hits.length) {
    status('Nothing cached matches that.');
    return;
  }
  const filter = state.searchFilter;
  const hits = view.hits.filter((h) => searchFilterMatches(h, filter) && searchNarrowMatches(h));
  const narrowedWindow = (filter !== 'all' || state.searchSender || state.searchDays) && view.full;
  // The count is filled in before the empty state, so a filter that leaves
  // nothing still says which filters are doing it instead of an empty line.
  const parts = [String(hits.length), searchFilterLabel()];
  const senderName = state.searchSender ? searchSelectedSenderName(view) : '';
  if (senderName) parts.push(senderName);
  if (state.searchDays) parts.push(searchWindowLabel());
  if (narrowedWindow) parts.push(t('Filtered from the newest cached matches only.'));
  if (!hits.length) {
    status('No cached message matches those filters.');
    count.textContent = parts.join(' · ');
    return;
  }
  box.innerHTML = hits.map((h) => `<button type="button" class="hit" data-peer="${esc(h.peer_key)}" data-message="${esc(h.msg_id)}">
      <div class="hit-title">${esc(h.peer_deleted || isDeletedPeer(peerOf(h.peer_key)) ? t('Deleted Account') : (h.title || h.peer_key))}</div>
      ${searchRowSender(h)}
      <div class="hit-text">${esc(h.text)}</div>
    </button>`).join('');
  $$('.hit', box).forEach((button, index) => button.addEventListener('click', () => {
    // Keyboard activation uses the same button handler. A detached row or a
    // row restored from a replaced filter/query cannot open a different chat.
    if (!searchSnapshotCurrent(view) || view.phase !== 'ready' ||
        state.searchFilter !== filter || !box.contains(button)) return;
    const hit = hits[index];
    closeOverlays();
    openPeer(hit.peer_key, hit.msg_id);
  }));
  count.textContent = parts.join(' · ');
}

function openSearch(peer = null) {
  if (restoringSearchLauncher) return;
  const overlay = $('#overlay');
  if (overlay.hidden || state.forwardID) {
    searchReturn = {
      launcher: document.activeElement, account: signedInAccount(),
      scope: chatMenuScope(), chatLoad: state.chatLoad,
    };
  }
  state.searchPeer = peer;
  state.forwardID = null;
  state.searchFilter = 'all';
  state.searchSender = '';
  state.searchSenderEntry = null;
  state.searchDays = 0;
  state.searchSnapshot = null;
  overlay.hidden = false;
  const input = $('#palette-input');
  renderSearchFilters();
  renderSearchResults();
  const label = peer ? t('Search cached messages in this chat') : t('Search every message you have cached');
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  if (state.searchScope !== 'local') setSearchScope('local');
  input.focus();
  input.select();
  void runSearch(beginSearch(input.value));
}

async function runSearch(view) {
  if (!searchSnapshotCurrent(view) || !view.query.trim() || !view.account) return;
  const params = new URLSearchParams({ q: view.query });
  if (view.peer) params.set('peer', view.peer);
  try {
    const data = await api('/api/search?' + params);
    if (!searchSnapshotCurrent(view)) return;
    if (!data || (data.hits !== null && !Array.isArray(data.hits))) {
      view.phase = 'failed';
    } else {
      const hits = data.hits || [];
      view.hits = hits.filter(h => h && typeof h.peer_key === 'string' &&
        /^(user|chat|channel):[1-9]\d*$/.test(h.peer_key) &&
        Number.isSafeInteger(h.msg_id) && h.msg_id > 0 && (!view.peer || h.peer_key === view.peer));
      view.full = hits.length >= 40;
      view.phase = 'ready';
    }
  } catch {
    if (!searchSnapshotCurrent(view)) return;
    view.phase = 'failed';
  }
  renderSearchResults();
}

// ---------------------------------------------------------------------------
// The public directory.
//
// Telegram's contacts.search matches names and usernames, not the text of
// posts, and it is a request to Telegram for every query: it can be rate
// limited per account, and the account is the reader's. So this half is a scope
// they choose, it waits longer than the local search, one query at a time, and
// it says what it is in plain words rather than leaving an empty group looking
// broken.

const WORLD_SCOPE_NOTE = 'Public search matches names and usernames, not the text of posts.';
const WORLD_DEBOUNCE_MS = 450;

function worldSnapshotCurrent(view) {
  // The same conditions the local gate uses, in the same order. Each one closes
  // a way for a stale answer to draw: the scope, the snapshot, the request, a
  // palette that is still open, a forward that is not running, and the account
  // the question was asked for - a directory answer from the previous account
  // would otherwise draw that account's rows into this one.
  return !!view && state.searchScope === 'public' && state.worldSnapshot === view &&
    state.worldRequest === view.request && !$('#overlay').hidden && !state.forwardID &&
    view.account === signedInAccount();
}

function setSearchScope(scope) {
  // The picker has no scope: it chooses a destination. Guarded here as well as
  // by hiding the row, because a click that arrives from a queued event or a
  // keyboard path must not turn a forward into a directory search.
  if (state.forwardID) return;
  const next = scope === 'public' || scope === 'everywhere' ? scope : 'local';
  if (state.searchScope === next) return;
  state.searchScope = next;
  state.worldRequest++;
  state.worldSnapshot = null;
  state.searchRequest++;
  state.searchSnapshot = null;
  for (const button of $$('#palette-scopes .palette-scope')) {
    button.setAttribute('aria-pressed', String(button.dataset.scope === next));
  }
  const note = $('#palette-note');
  if (note) {
    note.textContent = next === 'public' ? t(WORLD_SCOPE_NOTE) : (next === 'everywhere' ? t(EVERYWHERE_SCOPE_NOTE) : '');
    note.hidden = next === 'local';
  }
  // The field says what it searches. In the public scope that is the directory
  // by name or username - not "every message you have cached", and not "in this
  // chat", which the directory does not search at all.
  const input = $('#palette-input');
  if (input) {
    const label = next === 'public'
      ? t('Type a name or @username to search Telegram’s public directory.')
      : (next === 'everywhere'
        ? t(EVERYWHERE_EMPTY)
        : (state.searchPeer ? t('Search cached messages in this chat') : t('Search every message you have cached')));
    input.placeholder = label;
    input.setAttribute('aria-label', label);
  }
  // The filters narrow cached messages; in the public scope there are none.
  const filters = $('#palette-filters');
  if (filters) filters.hidden = next !== 'local';
  clearSearchNarrow();
  $('#palette-results').replaceChildren();
  $('#palette-count').textContent = '';
  const query = $('#palette-input')?.value || '';
  if (next === 'public') {
    beginWorldSearch(query);
    if (query.trim()) void runWorldSearch();
  } else if (next === 'everywhere') {
    // Nothing runs here: this scope is asked for with Enter, and a scope change
    // is not a request to spend the account's search rate limit.
    beginEverywhereSearch(query);
  } else if (query.trim()) {
    void runSearch(beginSearch(query));
  }
}

function beginWorldSearch(query) {
  // A wait that is still running is inherited, not reset: the snapshot is
  // replaced on every keystroke, and a wait kept only on the snapshot was gone
  // by the next character, so the query it was meant to stop went out anyway.
  const waiting = state.worldWaitUntil > Date.now();
  const view = {
    request: ++state.worldRequest, query: String(query || ''),
    phase: waiting ? 'waiting' : (String(query || '').trim() ? 'pending' : 'idle'),
    exact: null, results: [], hidden: 0,
    wait: waiting ? Math.max(1, Math.ceil((state.worldWaitUntil - Date.now()) / 1000)) : 0,
    error: '',
    // Which account asked. A directory answer belongs to the session that asked
    // for it; without this the guard cannot tell one account from another.
    account: signedInAccount(),
  };
  state.worldSnapshot = view;
  // One timer per scope, re-armed rather than stacked, and it reads the current
  // snapshot when it fires so the query typed during the wait is the one that
  // runs when the wait ends.
  if (waiting) armWorldWait(state.worldWaitUntil);
  renderWorldResults();
  return view;
}

// Ending a wait is one thing, so it is one function: the field is the account's
// and the timer is the thing that would resume a search from a session that has
// gone. Both go together or neither does.
function clearWorldWait() {
  state.worldWaitUntil = 0;
  if (state.worldWaitTimer) clearTimeout(state.worldWaitTimer);
  state.worldWaitTimer = null;
}

function armWorldWait(until) {
  if (state.worldWaitTimer) clearTimeout(state.worldWaitTimer);
  state.worldWaitTimer = null;
  const remaining = until - Date.now();
  if (!(remaining > 0)) { state.worldWaitUntil = 0; return; }
  state.worldWaitUntil = until;
  state.worldWaitTimer = setTimeout(() => {
    state.worldWaitTimer = null;
    state.worldWaitUntil = 0;
    const current = state.worldSnapshot;
    if (!current) return;
    if (current.phase === 'waiting') {
      current.phase = 'idle';
      current.wait = 0;
      renderWorldResults();
    }
    if (current.query.trim()) void runWorldSearch();
  }, remaining);
}

async function runWorldSearch() {
  const view = state.worldSnapshot;
  if (!worldSnapshotCurrent(view) || !view.query.trim()) return;
  // A flood wait has to stop the queries, not just describe them: every extra
  // request lengthens it, and the account that pays is the reader's. Read from
  // the scope, because the view in hand is the one this keystroke just built.
  if (state.worldWaitUntil && Date.now() < state.worldWaitUntil) return;
  const params = new URLSearchParams({ q: view.query.trim() });
  let status = 0, data = null;
  try {
    const res = await fetch('/api/search/public?' + params, { headers: { 'Accept': 'application/json' } });
    status = res.status;
    try { data = await res.json(); } catch (e) { data = null; }
  } catch {
    if (worldSnapshotCurrent(view)) { view.phase = 'failed'; renderWorldResults(); }
    return;
  }
  if (!worldSnapshotCurrent(view)) return;
  if (status === 429) {
    // Telegram's own number, shown as a wait rather than retried in a loop:
    // the account that pays for a retry is the reader's.
    const wait = Number(data && data.retry_after) || 0;
    view.phase = 'waiting';
    view.wait = wait;
    // A second 429 while one is live replaces the wait rather than adding a
    // second timer to it: the later number is the one Telegram is enforcing.
    if (wait > 0) armWorldWait(Date.now() + wait * 1000);
    else state.worldWaitUntil = 0;
    renderWorldResults();
    return;
  }
  if (status !== 200 || !data || typeof data !== 'object') {
    view.phase = 'failed';
    // The server names the kind of failure and the page owns the sentence: a
    // forwarded sentence was English inside the Arabic interface, and the raw
    // error can carry a deadline or a data centre address.
    view.error = (data && typeof data.code === 'string' && data.code) || '';
    // The short technical detail the core sends beside the code - a Telegram
    // error type or an RPC number - so a screenshot of the line names the
    // cause. Only a short token is accepted here: anything longer, or carrying
    // a space and a path, is not a code and is not shown.
    const detail = data && typeof data.detail === 'string' ? data.detail.trim() : '';
    view.detail = /^(RPC )?[A-Z0-9_-]{2,40}$/.test(detail) ? detail : '';
    renderWorldResults();
    return;
  }
  // The server sends [] for an answer that matched nothing, and null only from
  // a build that predates that. Both mean "no rows", and neither is a failure:
  // reading null as a broken answer would turn "nothing matched" into an error.
  const rows = Array.isArray(data.results) ? data.results : (data.results == null ? [] : null);
  if (!rows) {
    view.phase = 'failed';
    renderWorldResults();
    return;
  }
  view.exact = data.exact && typeof data.exact === 'object' ? data.exact : null;
  view.results = rows.filter((row) => row && typeof row.kind === 'string' &&
    Number.isSafeInteger(row.id) && row.id > 0);
  view.hidden = Number(data.hidden) || 0;
  // The directory cannot say how many matches exist, only that this page was
  // full. A count printed as if it were the total is a wrong answer that looks
  // right, so the page says which part of the list it is showing.
  view.truncated = data.truncated === true;
  view.phase = 'ready';
  renderWorldResults();
}

// Each sentence is a t() literal so the Arabic table can see it. A code the
// page does not know is a failure it cannot describe, which is the generic line.
function worldErrorLine(code, detail) {
  // The sentence is for the person; the token goes to the log. A raw code in
  // brackets on screen is a machine talking, and it was in the screenshot he
  // sent: the line has to say what went wrong in words, and the code has to be
  // somewhere a bug report can still find it.
  if (code || detail) {
    // An allowlisted shape, not the raw payload: the detail can carry a request
    // id, an address or a fragment of what was typed, and a console that keeps
    // whatever arrived is a log that leaks. The code alone is what a bug report
    // needs to find this line again.
    const shape = typeof detail === 'string' ? `${detail.length} chars` : typeof detail;
    console.warn('uno: directory search failed', String(code || 'no-code'), shape);
  }
  const withDetail = (sentence) => sentence;
  // Every case carries the code, not only the named ones. A failure that says
  // "failed" and nothing else is unreadable in a screenshot and undiagnosable
  // afterwards, which is what turned three different faults into one sentence.
  switch (code) {
    case 'search_offline': return withDetail(t('Telegram is not connected yet. Try again in a moment.'));
    case 'search_timeout': return withDetail(t('The directory took too long to answer. Try again.'));
    case 'search_no_answer': return withDetail(t('Telegram did not answer the directory request. Try again in a moment.'));
    case 'search_refused': return withDetail(t('Telegram refused the directory search.'));
    case 'search_username': return withDetail(t('Telegram could not look up that username.'));
    // A wait is not a failure: the request was fine and the account is being
    // asked to stop for a while. It used to fall through to "the search failed",
    // which is the one answer that tells the person nothing they can act on.
    case 'search_flood': return withDetail(t('Telegram is asking you to wait before searching again.'));
    default: return withDetail(t('The directory search failed.'));
  }
}

function worldPeerKey(row) {
  return (row.kind === 'user' ? 'user:' : 'channel:') + row.id;
}

function renderWorldResults() {
  if (state.searchScope !== 'public') return;
  const box = $('#palette-results');
  const count = $('#palette-count');
  const view = state.worldSnapshot;
  box.replaceChildren();
  count.textContent = '';
  if (!view || !view.query.trim()) {
    box.innerHTML = `<div class="hit-empty" role="status">${esc(t('Type a name or @username to search Telegram’s public directory.'))}</div>`;
    return;
  }
  if (view.phase === 'pending') {
    box.innerHTML = `<div class="hit-empty" role="status">${esc(t('Searching Telegram…'))}</div>`;
    return;
  }
  if (view.phase === 'waiting') {
    const line = view.wait > 0
      ? t('Telegram asks you to wait {s}s before searching again.').replace('{s}', String(view.wait))
      : t('Telegram is rate limiting this account. Try again shortly.');
    box.innerHTML = `<div class="hit-empty" role="status">${esc(line)}</div>`;
    return;
  }
  if (view.phase === 'failed') {
    // The server's own sentence when it sent one, ours when it did not: a
    // connection that is not up yet and a request that timed out need different
    // answers, and one line for both told the reader nothing.
    const line = worldErrorLine(view.error, view.detail);
    box.innerHTML = `<div class="hit-empty" role="status">${esc(line)}</div>`;
    return;
  }
  const groups = [];
  if (view.exact) groups.push([t('Exact username'), [view.exact]]);
  const channels = view.results.filter((row) => row.kind === 'channel' || row.kind === 'group');
  const people = view.results.filter((row) => row.kind === 'user');
  if (channels.length) groups.push([t('Channels and groups'), channels]);
  if (people.length) groups.push([t('People'), people]);
  if (!groups.length) {
    // A name can match only chats with no public username: nothing here can be
    // opened, and saying "nothing matched" would be false about the search.
    const message = view.hidden > 0
      ? t('{n} matched but has no public username, so it cannot be opened here.').replace('{n}', String(view.hidden))
      : t('Nothing matched that name.');
    box.innerHTML = `<div class="hit-empty" role="status">${esc(message)}</div>`;
    return;
  }
  const total = (view.exact ? 1 : 0) + view.results.length;
  count.textContent = view.truncated
    ? t('Showing the first {n} in the public directory').replace('{n}', String(total))
    : t('{n} in the public directory').replace('{n}', String(total));
  for (const [title, rows] of groups) {
    const section = document.createElement('div');
    section.className = 'palette-group';
    const heading = document.createElement('div');
    heading.className = 'palette-group-title';
    heading.textContent = title;
    section.append(heading);
    for (const row of rows) section.append(worldRow(row));
    box.append(section);
  }
  if (view.hidden > 0) {
    const note = document.createElement('p');
    note.className = 'palette-note';
    note.textContent = t('{n} more matched but has no public username, so it cannot be opened here.')
      .replace('{n}', String(view.hidden));
    box.append(note);
  }
}

function worldRow(row) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'palette-row';
  button.dataset.username = row.username || '';
  button.dataset.peer = worldPeerKey(row);
  const title = document.createElement('span');
  title.className = 'palette-row-title';
  title.textContent = row.title || (row.username ? '@' + row.username : worldPeerKey(row));
  button.append(title);
  if (row.username) {
    const handle = document.createElement('span');
    handle.className = 'palette-row-meta';
    handle.textContent = '@' + row.username;
    button.append(handle);
  }
  if (row.members) {
    const members = document.createElement('span');
    members.className = 'palette-row-meta';
    members.textContent = t('{n} members').replace('{n}', String(row.members));
    button.append(members);
  }
  // Telegram's own marks, before the row's state: a directory row is a
  // stranger's channel with a title, a username and a member count, and a
  // channel impersonating a real one looks identical without them.
  const dishonest = [];
  if (row.scam) dishonest.push(t('Scam'));
  if (row.fake) dishonest.push(t('Fake'));
  if (dishonest.length || row.restricted) {
    const warn = document.createElement('span');
    warn.className = 'palette-row-warning';
    if (dishonest.length) warn.append(document.createTextNode(dishonest.join(' · ')));
    if (row.restricted) {
      // Its own element: restricted says the content is limited somewhere, not
      // that the channel is dishonest, and the stylesheet already colours it
      // differently. A selector for an element nobody made is not a rule.
      if (dishonest.length) warn.append(document.createTextNode(' · '));
      const limited = document.createElement('span');
      limited.className = 'palette-row-restricted';
      limited.textContent = t('Restricted');
      warn.append(limited);
    }
    button.append(warn);
  }
  const state_ = document.createElement('span');
  state_.className = 'palette-row-state';
  state_.textContent = row.in_chats ? t('In your chats') : (row.joinable ? t('Not joined') : '');
  button.append(state_);
  button.disabled = !row.username;
  button.addEventListener('click', () => void openWorldResult(row, button));
  return button;
}

// Opening a directory result goes through the link flow, which resolves the
// username again and previews without joining. A username can be reassigned, so
// what comes back may not be what the list showed: that is refused and asked for
// again rather than opened, and nothing here ever offers Join for a chat the
// reader did not see in the list.
async function openWorldResult(row, button) {
  if (!row.username) return;
  const expected = worldPeerKey(row);
  // The resolve is a request, and the palette can move on while it is in
  // flight: a new query, a closed palette, a different account. Anything that
  // arrives after that must not close a newer palette or navigate in it, so the
  // state it belongs to is captured here and checked before acting.
  const view = state.worldSnapshot;
  const account = signedInAccount();
  const stillWanted = () => state.searchScope === 'public' && state.worldSnapshot === view &&
    signedInAccount() === account && !$('#overlay').hidden;
  button.disabled = true;
  try {
    const data = await api('/api/open-link', {
      method: 'POST', body: JSON.stringify({ url: 'https://t.me/' + row.username }),
    });
    if (!stillWanted()) return;
    if (!data || !data.peer) {
      toast(t('That chat cannot be opened from here.'), true);
      return;
    }
    if (data.peer !== expected) {
      // The username now belongs to a different chat. Do not open it, and do
      // not carry the old row's identity onto the new one.
      toast(t('That username now belongs to a different chat. Search again to see it.'), true);
      return;
    }
    closeOverlays();
    void openPeer(data.peer, data.post || 0);
  } catch (err) {
    if (!stillWanted()) return;
    toast(err && err.message ? err.message : t('That chat cannot be opened from here.'), true);
  } finally {
    button.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Searching Telegram's own index of this account's chats.
//
// The third scope, and the only one that asks Telegram for the text of
// messages rather than for names. That makes it the expensive one: it can be
// rate limited per account, the account is the reader's, and a message search
// is not something to fire on every keystroke. So it runs when the person asks
// for it - Enter in the field - and a flood wait stops it until the wait is
// over instead of being retried underneath it.

const EVERYWHERE_SCOPE_NOTE = 'This asks Telegram for the text of your messages. It runs when you press Enter, not as you type.';
const EVERYWHERE_EMPTY = 'Type a message to search every chat, group and channel on Telegram.';

Object.assign(AR, {
  'Messages on Telegram': 'الرسائل في تيليجرام',
  'This asks Telegram for the text of your messages. It runs when you press Enter, not as you type.':
    'هذا يطلب من تيليجرام نص رسائلك. يعمل عند الضغط على Enter، لا مع كل حرف تكتبه.',
  'Type a message to search every chat, group and channel on Telegram.':
    'اكتب نص رسالة للبحث في كل محادثاتك ومجموعاتك وقنواتك في تيليجرام.',
  'Press Enter to search Telegram for this text.': 'اضغط Enter للبحث عن هذا النص في تيليجرام.',
  'Nothing matched that message.': 'لا شيء يطابق هذا النص.',
  '{n} matched but has no text to show.': '{n} نتيجة بلا نص لعرضه.',
  '{n} more matched but has no text to show.': '{n} نتيجة أخرى بلا نص لعرضه.',
  'Showing the first {n} messages on Telegram': 'أول {n} رسالة في تيليجرام',
  '{n} messages on Telegram': '{n} رسالة في تيليجرام',
  'Could not search your messages on Telegram. Try again.': 'تعذّر البحث في رسائلك على تيليجرام. أعد المحاولة.',
  'The search took too long to answer. Try again.': 'استغرق البحث وقتًا طويلًا. أعد المحاولة.',
});

// The Appearance preview says what it is, and its two sample bubbles are
// translated like every other sentence on the page.
Object.assign(AR, {
  'Preview': 'معاينة',
  'Sara': 'سارة',
  'This is how your messages look.': 'هكذا تبدو رسائلك.',
  'And this is yours.': 'وهذه رسائلك أنت.',
  'OLED': 'OLED (أسود)',
  'Warm Light': 'فاتح دافئ',
});

// Strings the page showed in English because they never went through t(): the
// boot steps, the chat-list banner, the settings status lines and a few labels
// that were written straight into textContent. The Arabic below is proposed and
// waits on a reader's eye; nothing else about them is new.
Object.assign(AR, {
  'Hide': 'إخفاء',
  'Hide on this device': 'إخفاء على هذا الجهاز',
  'Show this message again': 'إظهار هذه الرسالة مجددًا',
  'Hidden on this device': 'مخفية على هذا الجهاز',
  'Shown again': 'أُظهرت مجددًا',
  'Show hidden messages': 'إظهار الرسائل المخفية',
  'Hide hidden messages again': 'إخفاء الرسائل المخفية مجددًا',
  'Premium': 'بريميوم',
  'Too many attempts. Telegram asks you to wait {wait}.': 'محاولات كثيرة جدًا. يطلب تيليجرام منك الانتظار {wait}.',
  'Reading the current Telegram setting…': 'جارٍ قراءة إعداد تيليجرام الحالي…',
  'Sign in to manage this setting.': 'سجّل الدخول لإدارة هذا الإعداد.',
  'Could not load the Telegram setting.': 'تعذّر تحميل إعداد تيليجرام.',
  'Saved to your Telegram account.': 'تم الحفظ في حسابك على تيليجرام.',
  'Telegram did not apply that choice.': 'لم يطبّق تيليجرام هذا الاختيار.',
  'Could not confirm the change.': 'تعذّر تأكيد التغيير.',
  ' Reopen Settings to check the current value.': ' أعد فتح الإعدادات للتحقق من القيمة الحالية.',
  'Your chats did not load:': 'لم تُحمّل محادثاتك:',
  'Loading your chats…': 'جارٍ تحميل محادثاتك…',
  'Still loading your chats…': 'لا يزال تحميل محادثاتك جاريًا…',
  'Telegram says this account has no chats yet.': 'يقول تيليجرام إن هذا الحساب لا يحتوي على محادثات بعد.',
  'A credential is saved on this device.': 'توجد بيانات اعتماد محفوظة على هذا الجهاز.',
  'No credential saved. The Vault still works without it.': 'لا توجد بيانات اعتماد محفوظة. تعمل الخزنة من دونها.',
  'Could not read the TMDB setting.': 'تعذّرت قراءة إعداد TMDB.',
  'Starting the core…': 'جارٍ بدء النواة…',
  'Waiting for the core… (try {n})': 'في انتظار النواة… (المحاولة {n})',
  'Change TMDB match': 'تغيير مطابقة TMDB',
  'Find on TMDB': 'ابحث في TMDB',
});

function everywhereSnapshotCurrent(view) {
  // The same conditions the local and directory gates use: the scope, this
  // snapshot, this request, a palette still open, no forward running, and the
  // account that asked - an answer from the previous account must not draw.
  return !!view && state.searchScope === 'everywhere' && state.everywhereSnapshot === view &&
    state.everywhereRequest === view.request && !$('#overlay').hidden && !state.forwardID &&
    view.account === signedInAccount();
}

function beginEverywhereSearch(query) {
  const view = {
    request: ++state.everywhereRequest, query: String(query || ''),
    account: signedInAccount(),
    phase: String(query || '').trim() ? 'idle' : 'idle',
    hits: [], hidden: 0, truncated: false, wait: 0, error: '',
  };
  state.everywhereSnapshot = view;
  renderEverywhereResults();
  return view;
}

async function runEverywhereSearch() {
  const view = state.everywhereSnapshot;
  if (!everywhereSnapshotCurrent(view) || !view.query.trim()) return;
  // A wait has to stop the queries, not just describe them: every extra request
  // lengthens it, and the account that pays is the reader's.
  if (state.everywhereWaitUntil && Date.now() < state.everywhereWaitUntil) {
    view.phase = 'waiting';
    view.wait = Math.max(1, Math.ceil((state.everywhereWaitUntil - Date.now()) / 1000));
    renderEverywhereResults();
    return;
  }
  view.phase = 'pending';
  renderEverywhereResults();
  const params = new URLSearchParams({ q: view.query.trim() });
  let status = 0, data = null;
  try {
    const res = await fetch('/api/search/everywhere?' + params, { headers: { 'Accept': 'application/json' } });
    status = res.status;
    try { data = await res.json(); } catch (e) { data = null; }
  } catch {
    if (everywhereSnapshotCurrent(view)) { view.phase = 'failed'; renderEverywhereResults(); }
    return;
  }
  if (!everywhereSnapshotCurrent(view)) return;
  if (status === 429) {
    // Telegram's own number, shown as a wait rather than retried in a loop.
    const wait = Number(data && data.retry_after) || 0;
    view.phase = 'waiting';
    view.wait = wait;
    state.everywhereWaitUntil = wait > 0 ? Date.now() + wait * 1000 : 0;
    renderEverywhereResults();
    return;
  }
  if (status !== 200 || !data || typeof data !== 'object') {
    view.phase = 'failed';
    view.error = (data && typeof data.code === 'string' && data.code) || '';
    renderEverywhereResults();
    return;
  }
  const rows = Array.isArray(data.hits) ? data.hits : (data.hits == null ? [] : null);
  if (!rows) {
    view.phase = 'failed';
    renderEverywhereResults();
    return;
  }
  // The same filter the local search applies, because these rows are opened the
  // same way: a peer this page cannot address and a message id it cannot use
  // would be a row that does nothing when clicked.
  view.hits = rows.filter((h) => h && typeof h.peer_key === 'string' &&
    /^(user|chat|channel):[1-9]\d*$/.test(h.peer_key) &&
    Number.isSafeInteger(h.msg_id) && h.msg_id > 0);
  view.hidden = Number(data.hidden) || 0;
  view.truncated = data.truncated === true;
  view.phase = 'ready';
  state.everywhereWaitUntil = 0;
  renderEverywhereResults();
}

// Each sentence is a t() literal so the Arabic table can see it.
function everywhereErrorLine(code) {
  switch (code) {
    case 'search_offline': return t('Telegram is not connected yet. Try again in a moment.');
    case 'search_timeout': return t('The search took too long to answer. Try again.');
    default: return t('Could not search your messages on Telegram. Try again.');
  }
}

function renderEverywhereResults() {
  if (state.searchScope !== 'everywhere') return;
  const box = $('#palette-results');
  const count = $('#palette-count');
  const view = state.everywhereSnapshot;
  box.replaceChildren();
  count.textContent = '';
  if (!view || !view.query.trim()) {
    box.innerHTML = `<div class="hit-empty" role="status">${esc(t(EVERYWHERE_EMPTY))}</div>`;
    return;
  }
  if (view.phase === 'idle') {
    box.innerHTML = `<div class="hit-empty" role="status">${esc(t('Press Enter to search Telegram for this text.'))}</div>`;
    return;
  }
  if (view.phase === 'pending') {
    box.innerHTML = `<div class="hit-empty" role="status">${esc(t('Searching Telegram…'))}</div>`;
    return;
  }
  if (view.phase === 'waiting') {
    const line = view.wait > 0
      ? t('Telegram asks you to wait {s}s before searching again.').replace('{s}', String(view.wait))
      : t('Telegram is rate limiting this account. Try again shortly.');
    box.innerHTML = `<div class="hit-empty" role="status">${esc(line)}</div>`;
    return;
  }
  if (view.phase === 'failed') {
    box.innerHTML = `<div class="hit-empty" role="status">${esc(everywhereErrorLine(view.error))}</div>`;
    return;
  }
  if (!view.hits.length) {
    const message = view.hidden > 0
      ? t('{n} matched but has no text to show.').replace('{n}', String(view.hidden))
      : t('Nothing matched that message.');
    box.innerHTML = `<div class="hit-empty" role="status">${esc(message)}</div>`;
    return;
  }
  // The row is the local search's row, because it is the same row: the same
  // fields, and the same click opens the chat at the message.
  box.innerHTML = view.hits.map((h) => `<button type="button" class="hit" data-peer="${esc(h.peer_key)}" data-message="${esc(h.msg_id)}">
      <div class="hit-title">${esc(h.title || h.peer_key)}</div>
      <div class="hit-meta">${esc(rowTime(h.ts))}</div>
      <div class="hit-text">${esc(h.text)}</div>
    </button>`).join('');
  $$('.hit', box).forEach((button, index) => button.addEventListener('click', () => {
    if (!everywhereSnapshotCurrent(view) || view.phase !== 'ready' || !box.contains(button)) return;
    const hit = view.hits[index];
    closeOverlays();
    void openPeer(hit.peer_key, hit.msg_id);
  }));
  // A page, not a result set: Telegram gives no total, so the page says which
  // part of the list it is showing rather than a count that looks like all of it.
  count.textContent = view.truncated
    ? t('Showing the first {n} messages on Telegram').replace('{n}', String(view.hits.length))
    : t('{n} messages on Telegram').replace('{n}', String(view.hits.length));
  if (view.hidden > 0) {
    const note = document.createElement('p');
    note.className = 'palette-note';
    note.textContent = t('{n} more matched but has no text to show.').replace('{n}', String(view.hidden));
    box.append(note);
  }
}

function dismissSearch() {
  const target = searchReturn;
  closeOverlays();
  const { launcher } = target || {};
  if (target && target.account && target.account === signedInAccount() && target.scope === chatMenuScope() &&
      target.chatLoad === state.chatLoad && !accountView.changing && !$('#app').hidden &&
      launcher?.isConnected && launcher.getClientRects().length &&
      launcher !== document.body && !$('#overlay').contains(launcher)) {
    // Returning to the sidebar input must not immediately open search again.
    restoringSearchLauncher = true;
    try { launcher.focus({ preventScroll: true }); }
    finally { restoringSearchLauncher = false; }
    return;
  }
  // The launcher is gone or the view changed while the palette was open, so
  // there is nothing to return to. Move the keyboard out of the overlay that
  // just closed: the history when it is on screen, otherwise the sidebar
  // search field, which must not reopen the palette on the way in.
  const history = $('#messages'), sidebar = $('#search');
  const landing = history.getClientRects().length ? history : sidebar.getClientRects().length ? sidebar : null;
  if (!landing) {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return;
  }
  restoringSearchLauncher = true;
  try { landing.focus({ preventScroll: true }); }
  finally { restoringSearchLauncher = false; }
}

function restoreFolderSettingsFocus(target) {
  if (!target || accountView.changing || !target.account || signedInAccount() !== target.account ||
      chatMenuScope() !== target.scope || $('#app').hidden) return;
  const bar = $('#folders');
  const chips = $$('.chip', bar).filter(chip => chip.getClientRects().length);
  const chip = chips.find(chip => chip.dataset.folder === target.id) ||
    chips.find(chip => chip.dataset.folder === state.folder);
  if (chip) {
    chip.focus({ preventScroll: true });
    revealFolderChip(bar, chip);
  } else {
    $('#btn-settings').focus({ preventScroll: true });
  }
}

function closeOverlays() {
  closeChatInvite();
  closePeerProfile();
  closeFolderPreview();
  state.searchRequest++;
  state.searchSnapshot = null;
  searchReturn = null;
  // The wait itself stays - it is the account's, and Telegram is still counting
  // it down - but the timer that would resume the search does not outlive the
  // palette. The next search re-arms it from state.worldWaitUntil.
  if (state.worldWaitTimer) clearTimeout(state.worldWaitTimer);
  state.worldWaitTimer = null;
  $('#overlay').hidden = true;
  const settings = $('#settings');
  const wasSettings = settings.open;
  const folderReturn = wasSettings ? folderSettingsReturn : null;
  folderSettingsReturn = null;
  settings.close();
  restoreFolderSettingsFocus(folderReturn);
  // The sidebar re-renders when the window crosses a width, which replaces the
  // control that opened Settings; the browser's own restore then points at a
  // detached node and focus stays inside a dialog that has closed. Restore by
  // identity instead, with a defined fallback rather than nowhere.
  if (wasSettings) {
    const openerID = settingsOpenerID;
    settingsOpenerID = '';
    // The browser's own restore runs after close() returns and points at the
    // node that opened the dialog, which a re-render may have replaced. Give it
    // the frame, then put focus somewhere real if it landed nowhere.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !settings.contains(active)) return;
      const opener = openerID ? document.getElementById(openerID) : null;
      // In order: the control that opened it, the gear, the way back to the list
      // when the sidebar is not on screen, then the applied folder chip. Focus
      // always lands on something real.
      const target = [opener, $('#btn-settings'), $('#chat-back'), $('#folders .chip.active')]
        .find(el => el && el.getClientRects().length);
      if (target) target.focus({ preventScroll: true });
    });
  }
  invalidateSupportView();
  readTimeSettings.request++;
  invalidateAccountSessions();
  ++tmdbSettings.revision;
  $("#tmdb-credential").value = "";
  if (state.forwardID) {
    state.forwardID = null;
    $('#palette-input').placeholder = t('Search every message you have cached');
  }
}

/* ---------- my Telegram profile ---------- */

// This editor belongs to the signed-in account only. Drafts live in this
// dialog, never in local storage or the account/peer cache.
let myProfileEdit = null;
const myProfileFields = { first_name: 'my-profile-first', last_name: 'my-profile-last', bio: 'my-profile-bio' };

function myProfileCurrent(target) {
  return myProfileEdit === target && $('#my-profile').open && $('#settings').open &&
    !accountView.changing && target.account === signedInAccount() && target.scope === chatMenuScope();
}

function myProfilePayload(data, target) {
  return data?.account_id === target.account && Object.keys(myProfileFields).every(key => typeof data[key] === 'string') &&
    Number.isInteger(data.name_limit) && data.name_limit >= 1 && data.name_limit <= 64 &&
    Number.isInteger(data.bio_limit) && data.bio_limit >= 1 && data.bio_limit <= 1024;
}

function clearMyProfile() {
  myProfileEdit = null;
  $('#my-profile').close();
  for (const id of Object.values(myProfileFields)) $('#' + id).value = '';
  $('#my-profile-limit').textContent = '';
  $('#my-profile-status').textContent = '';
  resetProfileGiftPreview($('#my-profile-gifts'));
}

function myProfileChanges(target) {
  const patch = { account_id: target.account };
  for (const [field, id] of Object.entries(myProfileFields)) {
    const value = $('#' + id).value;
    if (value !== target.before[field] && value.trim() !== target.before[field]) patch[field] = value.trim();
  }
  return patch;
}

function myProfilePaint(target) {
  if (!myProfileCurrent(target)) return;
  const fields = $('#my-profile-fields');
  const save = $('#my-profile-save');
  const cancel = $('#my-profile-cancel');
  fields.setAttribute('aria-busy', String(target.loading || target.saving));
  fields.disabled = !target.before || target.saving || target.uncertain;
  cancel.disabled = target.saving;
  $('#my-profile-retry').hidden = !!target.before || target.loading;
  save.disabled = true;
  if (!target.before) return;
  const patch = myProfileChanges(target);
  const used = [...$('#my-profile-bio').value.trim()].length;
  $('#my-profile-limit').textContent = t('{used} of {limit} characters')
    .replace('{used}', String(used)).replace('{limit}', String(target.before.bio_limit));
  if (fields.disabled) return;
  save.disabled = Object.keys(patch).length === 1;
}

async function loadMyProfile(target) {
  if (!myProfileCurrent(target) || target.loading || target.before) return;
  target.loading = true;
  const status = $('#my-profile-status');
  const retry = $('#my-profile-retry');
  status.textContent = t('Loading your Telegram profile…');
  // Retry disappears during loading. Keep keyboard focus inside the dialog.
  if (document.activeElement === retry) status.focus();
  myProfilePaint(target);
  try {
    const data = await withTimeout(api('/api/profile/self'), 14000);
    if (!myProfileCurrent(target)) return;
    if (!myProfilePayload(data, target)) throw new Error('invalid profile response');
    target.before = data;
    $('#my-profile-gifts').hidden = false;
    for (const [field, id] of Object.entries(myProfileFields)) {
      const control = $('#' + id);
      control.value = data[field];
      if (field !== 'bio') control.maxLength = data.name_limit;
    }
  } catch (_) {
    if (myProfileCurrent(target)) status.textContent = t('Could not load your Telegram profile.');
  } finally {
    if (myProfileCurrent(target)) {
      target.loading = false;
      myProfilePaint(target);
      const focus = document.activeElement;
      if (target.before) {
        // Hand off focus before clearing the status, which hides it.
        if (focus === status || focus === $('#my-profile-title')) $('#my-profile-first').focus();
        status.textContent = '';
      } else if (focus === status) {
        retry.focus();
      }
    }
  }
}

async function saveMyProfile(target) {
  if (!myProfileCurrent(target) || !target.before || target.saving || target.uncertain) return;
  const patch = myProfileChanges(target);
  if (Object.keys(patch).length === 1) return;
  const status = $('#my-profile-status');
  const invalidName = ['first_name', 'last_name'].find(field => Object.hasOwn(patch, field) && (
    (field === 'first_name' && !patch[field]) || patch[field].length > target.before.name_limit ||
    /[\p{Cc}\u2028\u2029]/u.test(patch[field])
  ));
  if (invalidName) {
    status.textContent = t('Enter a valid first and last name.');
    $('#' + myProfileFields[invalidName]).focus();
    return;
  }
  if (Object.hasOwn(patch, 'bio') && ([...patch.bio].length > target.before.bio_limit ||
      /[\p{Cc}\u2028\u2029]/u.test(patch.bio))) {
    status.textContent = t('The bio is too long or contains unsupported characters.');
    $('#my-profile-bio').focus();
    return;
  }
  target.saving = true;
  status.textContent = t('Saving your Telegram profile…');
  myProfilePaint(target);
  status.focus();
  try {
    const data = await withTimeout(api('/api/profile/self', { method: 'PUT', body: JSON.stringify(patch) }), 22000);
    if (!myProfileCurrent(target)) return;
    if (!myProfilePayload(data, target)) throw new Error('invalid save response');
    // Never refresh unrelated account data or copy a Telegram bio into
    // app-wide state. Only the confirmed matching self header gets updated.
    state.status.self = { ...state.status.self, first_name: data.first_name, last_name: data.last_name };
    renderSettings();
    clearMyProfile();
    toast(t('Profile saved to Telegram.'));
  } catch (err) {
    if (!myProfileCurrent(target)) return;
    if (err.code === 'profile_invalid_name' || err.code === 'profile_invalid_bio') {
      status.textContent = t(err.code === 'profile_invalid_name' ? 'Enter a valid first and last name.'
        : 'The bio is too long or contains unsupported characters.');
    } else {
      target.uncertain = true;
      status.textContent = t('Could not confirm the save. Reopen your profile to check Telegram before trying again.');
    }
  } finally {
    if (myProfileCurrent(target)) {
      target.saving = false;
      myProfilePaint(target);
      if (target.uncertain) $('#my-profile-cancel').focus();
    }
  }
}

function bindMyProfile() {
  const dialog = $('#my-profile');
  const settings = $('#settings');
  bindProfileGiftPreview($('#my-profile-gifts'), () => {
    const view = myProfileEdit;
    return view?.before && {view, peer:'user:' + view.account, current:() => myProfileCurrent(view)};
  });
  $('#my-profile-open').addEventListener('click', event => {
    const account = signedInAccount();
    const scope = chatMenuScope();
    if (!event.isTrusted || !settings.open || dialog.open || accountView.changing || !account || !scope) return;
    myProfileEdit = { account, scope, before: null, loading: false, saving: false, uncertain: false };
    dialog.showModal();
    $('#my-profile-title').focus();
    void loadMyProfile(myProfileEdit);
  });
  $('#my-profile-save').addEventListener('click', event => {
    if (event.isTrusted && myProfileEdit) void saveMyProfile(myProfileEdit);
  });
  $('#my-profile-retry').addEventListener('click', event => {
    if (event.isTrusted && myProfileEdit) void loadMyProfile(myProfileEdit);
  });
  $('#my-profile-cancel').addEventListener('click', () => clearMyProfile());
  $('#my-profile-form').addEventListener('submit', event => event.preventDefault());
  $('#my-profile-form').addEventListener('input', () => {
    if (myProfileEdit) myProfilePaint(myProfileEdit);
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!myProfileEdit?.saving) clearMyProfile();
  });
  settings.addEventListener('close', () => {
    if (!settings.open && dialog.open) clearMyProfile();
  });
}

/* ---------- settings ---------- */

const readTimeSettings = { request: 0, account: '', saved: null };
const sessionsView = { request: 0, account: '', generation: '', confirmation: null, list: [], busy: false };

function invalidateAccountSessions() {
  sessionsView.request++;
  sessionsView.account = '';
  sessionsView.generation = '';
  sessionsView.confirmation = null;
  sessionsView.list = [];
  sessionsView.busy = false;
  const list = $('#sessions-list');
  if (list) list.textContent = '';
}

// The active-sessions list in Settings: what Telegram says is signed in to
// this account, which one is this device, and a way to end another one.
// Ending the current session is Sign out (which clears this profile's cache),
// so the current row carries no end button.
async function loadAccountSessions(outcome = '') {
  const request = ++sessionsView.request;
  const account = signedInAccount();
  const list = $('#sessions-list');
  const status = $('#sessions-status');
  sessionsView.account = account;
  sessionsView.generation = '';
  sessionsView.confirmation = null;
  sessionsView.busy = false;
  sessionsView.list = [];
  list.innerHTML = '';
  $('#sessions-refresh').disabled = !account;
  status.textContent = account ? t('Reading active sessions from Telegram…') : t('Sign in to see your active sessions.');
  if (!account) return;
  const isCurrent = () => request === sessionsView.request && signedInAccount() === account;
  try {
    const data = await api('/api/account/sessions');
    if (!isCurrent()) return;
    if (data.account_id !== account || typeof data.generation !== 'string' || !data.generation ||
        !Array.isArray(data.sessions)) throw new Error(t('Settings changed. Reopen this panel.'));
    sessionsView.generation = data.generation;
    sessionsView.list = data.sessions;
    status.textContent = outcome || (data.sessions.length ? '' : t('No active sessions were reported.'));
    renderAccountSessions();
  } catch (err) {
    if (isCurrent()) {
      // A server or transport failure arrives in the server's own words. Some
      // of those words are ours - "Telegram did not answer." is a sentence the
      // interface says elsewhere and can say in the reader's language - and
      // those stay. One that is not in the table ("File not found") is a raw
      // system error the reader can do nothing with: they get our sentence and
      // the raw text goes to the log a bug report can carry.
      const ours = !!err.message && Object.prototype.hasOwnProperty.call(AR, err.message);
      if (err.status && !ours) console.warn('active sessions: request failed', err.status, err.message);
      const error = ours ? err.message : t('Could not load active sessions.');
      status.textContent = outcome ? outcome + ' ' + error : error;
    }
  }
}

function sessionWhen(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  return rowTime(ts, {});
}

function renderAccountSessions(focusSession) {
  const list = $('#sessions-list');
  list.innerHTML = '';
  // This device leads the list, the rest newest-active first: Telegram's own
  // order is not promised and one of these is the session the reader is using.
  const rows = [...sessionsView.list].sort((a, b) =>
    Number(!!b.current) - Number(!!a.current) || (b.date_active || 0) - (a.date_active || 0));
  const modelFor = s => (s.device_model || s.app_name || s.platform || t('Device')).trim();
  const models = rows.map(modelFor);
  const modelCounts = new Map();
  for (const model of models) modelCounts.set(model, (modelCounts.get(model) || 0) + 1);
  let focusButton = null;
  for (const [index, s] of rows.entries()) {
    const item = document.createElement('li');
    item.className = 'session-row' + (s.current ? ' current' : '');
    const model = models[index];
    // List position only disambiguates presentation; the selected session object
    // remains the identity used for focus and the confirmed action.
    const duplicate = modelCounts.get(model) > 1;
    const displayName = duplicate ? model + ' #' + (index + 1) : model;
    const platform = s.platform && s.platform !== model ? s.platform : '';
    const meta = [
      s.app_name && s.app_name !== model ? s.app_name : '',
      s.app_version ? 'v' + s.app_version : '',
      s.ip || '',
      s.country || '',
    ].filter(Boolean).join(' · ');
    const active = sessionWhen(s.date_active);
    const created = sessionWhen(s.date_created);
    const when = [active ? t('Last active') + ' ' + active : '', created ? t('Signed in') + ' ' + created : ''].filter(Boolean).join(' · ');
    item.innerHTML = '<div class="session-info">' +
      '<span class="session-name" dir="auto">' + esc(displayName) + (s.current ? ' <span class="session-this">' + esc(t('This device')) + '</span>' : '') + '</span>' +
      (platform ? '<span class="session-platform"></span>' : '') +
      (meta ? '<span class="session-meta" dir="ltr">' + esc(meta) + '</span>' : '') +
      (when ? '<span class="session-when"></span>' : '') +
      '</div>';
    if (platform) item.querySelector('.session-platform').textContent = platform;
    if (when) item.querySelector('.session-when').textContent = when;
    if (!s.current) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ghost danger session-end';
      button.textContent = t('End session');
      const deviceLabel = duplicate ? [displayName, platform, meta, when].filter(Boolean).join(' · ') : displayName;
      button.setAttribute('aria-label', t('End session') + ' · ' + deviceLabel);
      if (s === focusSession) focusButton = button;
      const confirmation = sessionsView.confirmation;
      button.disabled = sessionsView.busy || !!confirmation;
      button.addEventListener('click', () => {
        if (sessionsView.busy || sessionsView.confirmation || !sessionsView.generation) return;
        sessionsView.confirmation = { session: s, request: sessionsView.request, generation: sessionsView.generation };
        renderAccountSessions();
        list.querySelector('.session-end-cancel')?.focus();
      });
      item.appendChild(button);
      if (confirmation?.session === s) {
        const actions = document.createElement('div');
        const label = t('Confirm sign-out for this device') + ' · ' + deviceLabel;
        const prompt = document.createElement('p');
        prompt.dir = 'auto';
        prompt.textContent = label;
        actions.setAttribute('role', 'group');
        actions.setAttribute('aria-label', label);
        const confirmButton = document.createElement('button');
        confirmButton.type = 'button';
        confirmButton.className = 'ghost danger session-end-confirm';
        confirmButton.textContent = t('End session');
        confirmButton.setAttribute('aria-label', label);
        confirmButton.addEventListener('click', () => void endAccountSession(confirmation));
        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.className = 'ghost session-end-cancel';
        cancelButton.textContent = t('Cancel');
        cancelButton.addEventListener('click', () => {
          if (sessionsView.confirmation !== confirmation) return;
          sessionsView.confirmation = null;
          renderAccountSessions(confirmation.session);
        });
        actions.append(prompt, confirmButton, cancelButton);
        item.appendChild(actions);
      }
    }
    list.appendChild(item);
  }
  focusButton?.focus();
}

async function endAccountSession(confirmation) {
  const { account, request, generation } = sessionsView;
  const session = confirmation.session;
  if (sessionsView.confirmation !== confirmation || confirmation.request !== request ||
      confirmation.generation !== generation || !generation || !account || sessionsView.busy ||
      signedInAccount() !== account || !sessionsView.list.includes(session) || session.current) return;
  sessionsView.confirmation = null;
  sessionsView.busy = true;
  renderAccountSessions();
  $('#sessions-status').textContent = t('Ending the session on Telegram…');
  const isCurrent = () => request === sessionsView.request && generation === sessionsView.generation && signedInAccount() === account;
  const uncertain = t('Could not confirm whether the session ended.');
  let outcome = uncertain;
  try {
    const data = await api('/api/account/sessions/end', {
      method: 'POST', body: JSON.stringify({ account_id: account, hash: String(session.hash), generation }),
    });
    if (data?.ok === true) outcome = t('Session ended.');
  } catch (err) {
    if (err.message) outcome += ' ' + err.message;
  }
  if (!isCurrent()) return;
  sessionsView.busy = false;
  // The acknowledgement alone cannot tell us which devices are still listed.
  // Re-list once without issuing a second reset, even if the first timed out.
  await loadAccountSessions(outcome);
}

function signedInAccount() {
  const id = state.status?.self?.id;
  return state.status?.state === 'ready' && id ? String(id) : '';
}

function savedMessagesKey() {
  const id = signedInAccount();
  return /^[1-9]\d*$/.test(id) ? 'user:' + id : '';
}

// Saved Messages has no dialog until something is saved into it, and a fresh
// account has no row for it at all - the account menu was the only way in. The
// list draws a row for it from the account's own self peer and stops drawing it
// the moment the real dialog arrives.
//
// It is a row, not a dialog: nothing is written to state.dialogs, so it cannot
// be sent to Telegram, pinned, archived or left behind by the account it does
// not belong to. Everything the row does - opening, selecting, keyboard
// walking, drafts, the composer - goes through the same key the real chat will
// have, so the two rows are the same chat as far as the rest of the page knows.
function virtualSavedMessagesRow() {
  const key = savedMessagesKey();
  if (!key || state.folder !== 'all') return null;
  if (state.dialogs.some((d) => d.peer?.key === key)) return null;
  const peer = peerOf(key);
  if (!peer || isDeletedPeer(peer)) return null;
  return {
    peer,
    virtual: true,
    last: null,
    dialog: { unread: 0, unread_mark: false, unread_mentions: 0, folder: 0, pinned: false, order_ts: 0 },
  };
}

// Reveal the selection in its own strip. Global scrollIntoView can also
// scroll the dialog or its panel when the window changes size.
function revealSettingsTab(list, tab) {
  revealStripItem(list, tab, { inset: 4 }); // The 2px outline plus its 2px offset.
}

// Panels keep their existing controls mounted so a tab change never discards
// an unsaved field. Native dialog close still returns focus to its launcher.
function selectSettingsTab(id, focus = false) {
  const tabs = $$('.settings-tab', $('#settings'));
  const selected = tabs.find(tab => tab.id === id);
  // A search with no matches explicitly clears the selection and its panel.
  if (id !== null && (!selected || selected.hidden)) return;
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
  }
  $('#settings .settings-body').scrollTop = 0;
  if (focus && selected) selected.focus({ preventScroll: true });
  if (selected && $('#settings').open) revealSettingsTab(selected.parentElement, selected);
  if (id === 'settings-tab-downloads') void loadDownloadPreferences();
  if (id === 'settings-tab-storage') void renderStorageSettings();
  if (id === 'settings-tab-advanced') void renderAdvancedSettings();
  else clearAdvancedSettings();
  if (id === 'settings-tab-shortcuts') updateShortcutOverflow();
  if (id === 'settings-tab-appearance') renderAppearancePreview();
  if (id === 'settings-tab-account' && $('#settings').open) void loadAccountSessions();
  else invalidateAccountSessions();
}

// The count line under the settings search. English has two forms and Arabic
// has six, and "1 sections match" is the kind of wrong a test can pin as right
// if it asserts the sentence instead of the number, so the forms live in one
// place per language and the test drives this function for both.
const SETTINGS_MATCH_FORMS = {
  en: { one: '{n} section matches', other: '{n} sections match' },
  ar: {
    zero: 'لا أقسام مطابقة',
    one: 'قسم واحد مطابق',
    two: 'قسمان مطابقان',
    few: '{n} أقسام مطابقة',
    many: '{n} قسمًا مطابقًا',
    other: '{n} قسم مطابق',
  },
};

// The same for the file count, for the same reason: Arabic's dual is not "2
// ملفات", and a count noun is the first place a two-form table shows.
const SETTINGS_FILE_FORMS = {
  en: { one: '1 file, {size}', other: '{n} files, {size}' },
  ar: {
    zero: 'لا ملفات، {size}',
    one: 'ملف واحد، {size}',
    two: 'ملفان، {size}',
    few: '{n} ملفات، {size}',
    many: '{n} ملفًا، {size}',
    other: '{n} ملف، {size}',
  },
};

function settingsFileCountLabel(count, size) {
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'en';
  const forms = SETTINGS_FILE_FORMS[lang];
  const form = forms[new Intl.PluralRules(lang).select(count)] || forms.other;
  return form.replace('{n}', new Intl.NumberFormat(lang).format(count)).replace('{size}', size);
}

function settingsMatchLabel(count) {
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'en';
  const forms = SETTINGS_MATCH_FORMS[lang];
  const form = forms[new Intl.PluralRules(lang).select(count)] || forms.other;
  return form.replace('{n}', String(count));
}

// Whether a section exists at all is separate from whether the search is
// showing it: the Downloads panel only exists in the desktop bridge, and a
// filter that un-hid it would offer a page that cannot load anything.
function setSettingsTabAvailable(tab, available) {
  if (!tab) return;
  tab.dataset.available = available ? '1' : '0';
  tab.hidden = !available;
}

// The search filters sections by their own names and by the labels of the
// controls inside them, so a switch is found by what it says rather than by
// where it was filed. The panel text is the index: it is the same words the
// reader sees, so it cannot drift from them the way a hand-kept list would.
function filterSettingsTabs(query) {
  const tabs = $$('.settings-tab', $('#settings'));
  const q = String(query || '').trim().toLowerCase();
  let shown = 0;
  for (const tab of tabs) {
    const available = tab.dataset.available !== '0';
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    const haystack = (tab.textContent + ' ' + (panel ? panel.textContent : '')).toLowerCase();
    const match = available && (!q || haystack.includes(q));
    tab.hidden = !match;
    if (match) shown += 1;
  }
  const count = $('#settings-search-count');
  if (count) {
    count.textContent = !q ? '' : (shown ? settingsMatchLabel(shown) : t('No settings match that.'));
  }
  if (!shown) {
    selectSettingsTab(null);
    return 0;
  }
  // The selected section cannot stay selected while it is filtered out, or the
  // page would show a panel with no row in the list to explain it.
  const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
  if (!selected || selected.hidden) {
    const first = tabs.find(tab => !tab.hidden);
    if (first) selectSettingsTab(first.id);
  }
  return shown;
}

function bindSettingsTabs() {
  const list = $('#settings [role="tablist"]');
  setSettingsTabAvailable($('#settings-tab-downloads'), useBridge());
  for (const tab of $$('.settings-tab', $('#settings'))) {
    if (tab.dataset.available === undefined) setSettingsTabAvailable(tab, true);
  }
  const search = $('#settings-search');
  if (search && !search.dataset.bound) {
    search.dataset.bound = '1';
    search.addEventListener('input', () => filterSettingsTabs(search.value));
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && search.value) {
        // Clear the filter before the dialog's own Escape closes Settings.
        event.stopPropagation();
        event.preventDefault();
        search.value = '';
        filterSettingsTabs('');
        return;
      }
      if (event.key === 'Enter') {
        const first = $$('.settings-tab', $('#settings')).find(tab => !tab.hidden);
        if (first) { event.preventDefault(); selectSettingsTab(first.id, true); }
      }
    });
  }
  const shortcutList = $('#shortcut-list');
  if (shortcutList && !shortcutList.dataset.overflowBound) {
    shortcutList.dataset.overflowBound = '1';
    shortcutList.addEventListener('scroll', updateShortcutOverflow, { passive: true });
    window.addEventListener('resize', updateShortcutOverflow);
  }
  const compact = window.matchMedia('(max-width: 620px)');
  const setOrientation = () => list.setAttribute('aria-orientation', compact.matches ? 'horizontal' : 'vertical');
  setOrientation();
  compact.addEventListener('change', setOrientation);
  // A narrower strip can hide the active tab without changing orientation.
  // Do not change the tab, reset the panel's scroll, or move keyboard focus.
  new ResizeObserver(() => {
    if ($('#settings').open) revealSettingsTab(list, $('.settings-tab[aria-selected="true"]:not([hidden])', list));
  }).observe(list);
  list.addEventListener('click', event => {
    const tab = event.target.closest('.settings-tab');
    if (tab) selectSettingsTab(tab.id, true);
  });
  list.addEventListener('keydown', event => {
    const tabs = $$('.settings-tab:not([hidden])', list);
    const index = tabs.indexOf(event.target);
    if (index === -1 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let next;
    const rtl = document.documentElement.dir === 'rtl';
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (!compact.matches && event.key === 'ArrowUp') next = index - 1;
    else if (!compact.matches && event.key === 'ArrowDown') next = index + 1;
    else if (compact.matches && event.key === 'ArrowLeft') next = index + (rtl ? 1 : -1);
    else if (compact.matches && event.key === 'ArrowRight') next = index + (rtl ? -1 : 1);
    else return;
    event.preventDefault();
    selectSettingsTab(tabs[(next + tabs.length) % tabs.length].id, true);
  });
}

// The shortcuts page says so, in words, when there are more rows than fit. A
// scrollbar is invisible on platforms that draw overlay bars, and a fade over the
// last row dims text that is perfectly readable, so the cue is a sentence that
// appears only while there is something below it.
function updateShortcutOverflow() {
  const scroll = $('#shortcut-scroll');
  const list = $('#shortcut-list');
  const cue = $('#shortcut-more');
  if (!scroll || !list || !cue) return;
  const more = list.scrollHeight - list.clientHeight - list.scrollTop > 4;
  scroll.classList.toggle('has-more', more);
  cue.hidden = !more;
}

// Storage is a read-out of what this device holds, from two places that
// already exist: the chat list the page is showing, and the download rows the
// core keeps. Nothing here is estimated and nothing is a switch - a clear-cache
// button that only looked like one would be worse than no button.
function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'en';
  const number = (value) => new Intl.NumberFormat(lang).format(value);
  let text;
  if (n < 1024) {
    text = t('{n} B').replace('{n}', number(n));
  } else {
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = n / 1024, unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
    const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
    text = t('{n} {unit}').replace('{n}', number(rounded)).replace('{unit}', units[unit]);
  }
  return ltrIsolate(text);
}

// The build stamp the shell compiled into itself and hands to the page before
// any of the page's own script runs. Machine text, so it is not translated: a
// commit and a date read the same in every language.
function shellBuildStamp() {
  try {
    const value = String(window.__unoBuild || '');
    const [commit, date] = value.split('@');
    if (!commit || commit === 'unknown') return '';
    return ltrIsolate(date && date !== 'unknown' ? `${commit} \u00b7 ${date}` : commit);
  } catch {
    return '';
  }
}

// A Latin run inside an Arabic sentence reorders itself: the unit lands on the
// wrong side of the number, and a version triple reads backwards. The isolate
// keeps the run together, in its own direction, inside whatever sentence it
// sits in.
function ltrIsolate(text) {
  return '\u2066' + text + '\u2069';
}

async function renderStorageSettings() {
  const chats = $('#storage-chats');
  const files = $('#storage-files');
  if (!chats || !files) return;
  // The prose around the numbers is translated here rather than in the markup:
  // a sentence written into the page cannot be translated by a table keyed on
  // the English it starts as, and Settings' older panels are still English in
  // Arabic for exactly that reason.
  const chatsHint = $('#storage-chats-hint');
  if (chatsHint) chatsHint.textContent = t('The chats in your list that Uno has a local copy of.');
  const filesHint = $('#storage-files-hint');
  if (filesHint) filesHint.textContent = t('Files Uno fetched for you, and how much room they take on this device.');
  chats.textContent = String(Array.isArray(state.dialogs) ? state.dialogs.length : 0);
  files.textContent = t('Counting…');
  try {
    const data = await api('/api/downloads');
    const rows = Array.isArray(data && data.downloads) ? data.downloads : [];
    const done = rows.filter((row) => row && row.state === 'done');
    const bytes = done.reduce((sum, row) => sum + (Number(row.size) || 0), 0);
    files.textContent = done.length ? settingsFileCountLabel(done.length, formatBytes(bytes)) : t('None yet');
  } catch {
    // A download list that cannot be read is not a number, and saying so is
    // better than a zero that reads as "nothing downloaded".
    files.textContent = t('Could not read the download list.');
  }
}

// Advanced is the page a person opens when something is wrong: the build they
// are running, what the connection is doing, and what is cached.
//
// It has no copy button on purpose. A support report is copied from the Updates
// page, through the review step that shows the allowlisted text before anything
// reaches the clipboard; a second copy path here would hand over whatever the
// endpoint returned, including a field nobody reviewed.
//
// The numbers are the open panel's, for the open profile: the account and the
// panel are captured before the request and checked before anything is drawn,
// so a reply that arrives after the reader moved on is dropped rather than
// drawn under someone else's name.
function advancedToken() {
  return { account: signedInAccount(), scope: accountView.snapshot?.scope || '', panel: '#settings-panel-advanced' };
}

function advancedCurrent(token) {
  return token.account && token.account === signedInAccount() &&
    token.scope === (accountView.snapshot?.scope || '') && !accountView.changing &&
    $('#settings').open && !$(token.panel).hidden;
}

function clearAdvancedSettings() {
  for (const id of ['#advanced-build', '#advanced-connection', '#advanced-cache']) {
    const node = $(id);
    if (node) node.textContent = '…';
  }
}

async function renderAdvancedSettings() {
  const build = $('#advanced-build');
  const connection = $('#advanced-connection');
  const cache = $('#advanced-cache');
  if (!build || !connection || !cache) return;
  $('#advanced-build-hint').textContent = t('The version, revision and platform you are running.');
  $('#advanced-connection-hint').textContent = t('What Uno is doing with Telegram right now.');
  $('#advanced-cache-hint').textContent = t('Chats and peers kept in the local database.');
  $('#advanced-copy-hint').textContent = t('A support report is on the Updates and about page, where you read it before copying it.');
  const token = advancedToken();
  if (!advancedCurrent(token)) return;
  try {
    const data = await api('/api/support-report');
    if (!advancedCurrent(token)) return;
    const version = data && data.version ? String(data.version) : t('unknown');
    const revision = data && data.revision ? String(data.revision).slice(0, 7) : t('unknown');
    const platform = data && data.platform ? String(data.platform) : t('unknown');
    build.textContent = ltrIsolate([version, revision, platform].join(' · '));
    connection.textContent = data && data.connection ? String(data.connection) : t('unknown');
    const counts = (data && data.counts) || null;
    cache.textContent = counts
      ? t('{chats} chats, {peers} peers').replace('{chats}', String(counts.dialogs))
        .replace('{peers}', String(counts.peers))
      : t('Not reported');
  } catch {
    if (!advancedCurrent(token)) return;
    build.textContent = t('Could not read the diagnostics.');
    connection.textContent = t('Could not read the diagnostics.');
    cache.textContent = t('Could not read the diagnostics.');
  }
}

// Settings is written as markup, and a sentence written into the markup cannot
// be translated by a table keyed on the English it starts as. So the captions
// are walked once when the dialog opens and each one is looked up: an entry
// makes it Arabic, and no entry leaves it exactly as written, which is why this
// can land one panel at a time. Dynamic lines - statuses, read-outs, the about
// block - are skipped by id, because their text belongs to whatever wrote it.
const SETTINGS_DYNAMIC = /^(update-check-status|storage-|advanced-|support-report-|private-log-|about$)/;

function translateSettingsCaptions(root) {
  for (const node of root.querySelectorAll('p, strong, label')) {
    if (node.children.length) continue;
    if (node.id && SETTINGS_DYNAMIC.test(node.id)) continue;
    if (node.closest('.about')) continue;
    const text = node.textContent.trim();
    if (!text) continue;
    const translated = t(text);
    if (translated !== text) node.textContent = translated;
  }
}

// Which control opened Settings, so closing it can return focus there even after
// a re-render has replaced that control.
let settingsOpenerID = '';

function openSettingsAndExtras(tab = 'settings-tab-appearance') {
  const dialog = $('#settings');
  if (dialog.open) return;
  settingsOpenerID = document.activeElement?.id || '';
  // Settings opens unfiltered: a filter left from last time would hide the
  // section the reader was sent to.
  const search = $('#settings-search');
  if (search && search.value) { search.value = ''; filterSettingsTabs(''); }
  renderSettings();
  translateSettingsCaptions(dialog);
  selectSettingsTab(tab);
  dialog.showModal();
  selectSettingsTab(tab, tab !== 'settings-tab-appearance');
  loadReadTimePrivacy();
  loadTMDBSettings();
  loadGhost();
  loadKeep();
  loadPremium();
}

const downloadPreferences = { value: null, busy: false };

function paintDownloadPreferences() {
  const { value, busy } = downloadPreferences;
  const block = $('#download-preferences');
  block.hidden = !value;
  block.setAttribute('aria-busy', String(busy));
  const ask = $('#download-always-ask');
  const choose = $('#download-choose-folder');
  const reset = $('#download-reset-folder');
  ask.disabled = choose.disabled = !value;
  reset.disabled = !value?.custom && !(busy && document.activeElement === reset);
  for (const control of [ask, choose, reset]) {
    if (busy) control.setAttribute('aria-disabled', 'true');
    else control.removeAttribute('aria-disabled');
  }
  if (!value) return;
  ask.checked = value.always_ask;
  $('#download-folder-name').textContent = value.custom
    ? value.folder_name || t('Custom folder') : t('Downloads / Telegram Desktop');
}

function acceptDownloadPreferences(data) {
  if (data?.supported !== true || typeof data.always_ask !== 'boolean' || typeof data.custom !== 'boolean') return false;
  downloadPreferences.value = data;
  return true;
}

async function loadDownloadPreferences() {
  if (!useBridge() || downloadPreferences.busy) return;
  downloadPreferences.busy = true;
  paintDownloadPreferences();
  const status = $('#download-preferences-status');
  status.textContent = t('Loading…');
  try {
    // Its native route is read only after the user selects Downloads, not
    // while opening unrelated settings or preparing a support report.
    const data = await bridge.request('/__shell/download-preferences', 'GET', null, undefined, 5000);
    if (acceptDownloadPreferences(data)) status.textContent = '';
    else if (data?.supported === false) status.textContent = t('Download folder settings are available in the Windows app.');
    else throw new Error('missing download settings');
  } catch (_) {
    status.textContent = t('Could not load the desktop download settings. Try reopening this section.');
  } finally {
    downloadPreferences.busy = false;
    paintDownloadPreferences();
  }
}

async function setDownloadPreference(action, alwaysAsk) {
  if (!downloadPreferences.value || downloadPreferences.busy) {
    paintDownloadPreferences();
    return;
  }
  downloadPreferences.busy = true;
  paintDownloadPreferences();
  const status = $('#download-preferences-status');
  status.textContent = '';
  const focus = document.activeElement;
  try {
    const body = action === 'ask' ? {action, always_ask: alwaysAsk} : {action};
    const data = await bridge.request('/__shell/download-preferences', 'POST', body);
    if (!acceptDownloadPreferences(data)) throw new Error('Uno could not save the download settings.');
  } catch (err) {
    status.textContent = t(err.message || 'Uno could not save the download settings.');
  } finally {
    downloadPreferences.busy = false;
    const reset = $('#download-reset-folder');
    if ($('#settings').open && focus === reset && document.activeElement === reset && !downloadPreferences.value?.custom) {
      $('#download-choose-folder').focus({ preventScroll: true });
    }
    paintDownloadPreferences();
  }
}

async function loadReadTimePrivacy() {
  const request = ++readTimeSettings.request;
  const account = signedInAccount();
  const choice = $('#read-time-privacy');
  const status = $('#read-time-status');
  readTimeSettings.account = account;
  readTimeSettings.saved = null;
  choice.selectedIndex = -1;
  choice.disabled = true;
  $('#read-time-save').disabled = true;
  status.textContent = account ? t('Reading the current Telegram setting…') : t('Sign in to manage this setting.');
  if (!account) return;
  const isCurrent = () => request === readTimeSettings.request && signedInAccount() === account;
  try {
    const data = await api('/api/privacy/read-time');
    if (!isCurrent()) return;
    if (data.account_id !== account || typeof data.hide_read_time !== 'boolean') throw new Error('Settings changed. Reopen this panel.');
    readTimeSettings.saved = data.hide_read_time;
    choice.value = data.hide_read_time ? 'hide' : 'show';
    choice.disabled = false;
    status.textContent = '';
  } catch (err) {
    if (isCurrent()) status.textContent = err.message || t('Could not load the Telegram setting.');
  }
}

async function saveReadTimePrivacy() {
  const choice = $('#read-time-privacy');
  const save = $('#read-time-save');
  const status = $('#read-time-status');
  const { request, account, saved } = readTimeSettings;
  if (save.disabled || !account || saved === null || signedInAccount() !== account) return;
  const hide = choice.value === 'hide';
  choice.disabled = true;
  save.disabled = true;
  status.textContent = t('Saving to your Telegram account…');
  const isCurrent = () => request === readTimeSettings.request && signedInAccount() === account;
  try {
    const data = await api('/api/privacy/read-time', {
      method: 'PUT', body: JSON.stringify({ account_id: account, hide_read_time: hide }),
    });
    if (!isCurrent()) return;
    if (data.account_id !== account || typeof data.hide_read_time !== 'boolean') throw new Error('Telegram did not confirm the change.');
    readTimeSettings.saved = data.hide_read_time;
    choice.value = data.hide_read_time ? 'hide' : 'show';
    choice.disabled = false;
    status.textContent = data.hide_read_time === hide ? t('Saved to your Telegram account.') : t('Telegram did not apply that choice.');
  } catch (err) {
    if (isCurrent()) {
      // A connection error can happen after the server changes the setting.
      // Don’t show the old value as confirmed or offer an automatic retry.
      readTimeSettings.saved = null;
      choice.selectedIndex = -1;
      status.textContent = (err.message || t('Could not confirm the change.')) + t(' Reopen Settings to check the current value.');
    }
  }
}

function renderSettings() {
  const self = signedInAccount() && state.status.self;
  const name = self && ([self.first_name, self.last_name].filter(Boolean).join(' ') || t('You'));
  const details = self ? [
    [t('Username'), self.username && '@' + self.username, 'ltr'],
    [t('Phone number'), self.phone, 'ltr'],
    [t('Device name'), state.status.device_name, 'auto'],
  ].filter(([, value]) => value) : [];
  $('#account').innerHTML = self
    ? `${avatarHTML('user:' + self.id, name)}
       <div class="account-identity"><h4 dir="auto">${esc(name)}</h4>
       ${details.length ? `<dl class="account-meta">${details.map(([label, value, dir]) =>
         `<dt>${esc(label)}</dt><dd dir="${dir}">${esc(value)}</dd>`).join('')}</dl>` : ''}</div>`
    : `<div><h4>${esc(t('Not signed in'))}</h4></div>`;
  hydrateAvatars($('#account'));
  const about = state.about;
  if (about) {
    // The shell stamps itself at build time and hands the stamp over on the page
    // URL, so the build a person is running names itself even when the shell and
    // the core were built apart. The core's commit is the fallback for a page
    // that is not inside the shell, such as the harness.
    const stamped = shellBuildStamp();
    const commit = stamped || (about.commit && about.commit !== 'dev' ? about.commit.slice(0, 7) : 'dev build');
    invalidateSupportView();
    $('#about').innerHTML = `<strong>${esc(about.name)} ${esc(about.version)}</strong> <span class="soon">${esc(commit)}</span><br/>
      ${t('Made by')} ${esc(about.author)}. ${t('Licensed')} ${esc(about.license)}.<br/>
      ${esc(t(about.telegram))}<br/>
      ${esc(t('Uno is not affiliated with Telegram. It uses the Telegram API and is part of the Telegram ecosystem. You need your own api_id from my.telegram.org to sign in.'))}
      <div class="diag-note">${esc(t('The report holds this build’s version and platform, the connection state, counts of chats and peers, and for the last failed upload and the last failed thumbnail: the error text, the file size and a pseudonymous chat reference. It holds nothing else about your messages, and the raw log is separate and off.'))}</div>
      <button type="button" class="link-btn" id="review-support-report">${esc(t('Review support report'))}</button>
      <pre id="support-report-preview" dir="ltr" hidden></pre>
      <button type="button" class="link-btn" id="copy-support-report" disabled>${esc(t('Copy reviewed report'))}</button>
      <p id="support-report-status" role="status"></p>
      <details id="private-log-details">
        <summary>${esc(t('Private log (separate from the report)'))}</summary>
        <p>${esc(t('The last 200 log lines can contain chat names and recent messages from this device, including other profiles.'))}</p>
        <label class="diag-log-choice"><input type="checkbox" id="private-log-opt-in"> ${esc(t('I want to copy these private log lines separately.'))}</label>
        <button type="button" class="link-btn" id="copy-private-log" disabled>${esc(t('Copy private log'))}</button>
        <p id="private-log-status" role="status"></p>
      </details>`;
    bindSupportView($('#about'));
  }
}

let supportView = null;

function invalidateSupportView() {
  supportView?.invalidate();
}

// redactForPaste masks what must not travel: a media URL carries an access
// hash, and a file reference or a session string is a credential too. The core
// redacts a failure where it keeps it; this is the same rule applied to
// whatever arrives, so a field added later cannot leak by being unlisted.
function redactForPaste(text) {
  return String(text == null ? '' : text)
    .replace(/\b(?:https?|tg):\/\/[^\s"'<>]+/gi, (u) => {
      const i = u.indexOf('://');
      const rest = u.slice(i + 3);
      const host = rest.split(/[/?#]/)[0];
      return host ? u.slice(0, i + 3) + host + '/<redacted>' : '<redacted url>';
    })
    .replace(/[A-Za-z0-9_\-+/]{24,}={0,2}/g, (t) => (/\d/.test(t) ? '<redacted ' + t.length + ' chars>' : t))
    .replace(/\b\d{12,}\b/g, '<redacted id>')
    // A local failure names the file it could not open, and that name can be a
    // chat's own. The path goes; the operation and the reason stay. This
    // mirrors maskPaths in internal/diag/redact.go.
    .replace(/(^|[\s"'([{=,;])(?:[A-Za-z]:[\\/]|\/)(?=[^\s\/])[^"'\n]*?(?=:\s|["'\n]|\)|\]|,|$)/g,
      (m, lead) => lead + '<redacted path>');
}

// Mirrors supportRPC in internal/diag/support.go, which is the allowlist of
// record: a refusal travels as a code and an exact name, or not at all. The
// name has to be checked here too, because gotd derives it from the server's
// own text and a report is pasted into a chat window.
const SUPPORT_RPC_CODES = [303, 400, 401, 403, 404, 406, 420, 500];
const SUPPORT_RPC_NAMES = [
  'FILE_PART_INVALID', 'FILE_PARTS_INVALID', 'FILE_PART_LENGTH_INVALID', 'FILE_PART_MISSING',
  'FILE_REFERENCE_EXPIRED', 'FILE_REFERENCE_INVALID', 'FILE_ID_INVALID', 'MEDIA_INVALID',
  'PHOTO_INVALID_DIMENSIONS', 'CHAT_WRITE_FORBIDDEN', 'PEER_ID_INVALID', 'OFFSET_INVALID',
  'LIMIT_INVALID', 'LOCATION_INVALID', 'FLOOD_WAIT', 'FLOOD_PREMIUM_WAIT', 'SLOWMODE_WAIT',
];
function supportRPC(failure) {
  const code = failure.rpc_code;
  const name = failure.rpc_name;
  if (!SUPPORT_RPC_CODES.includes(code) || !SUPPORT_RPC_NAMES.includes(name)) return {};
  return { rpc_code: code, rpc_name: name };
}

function supportReportText(info) {
  if (info?.schema !== 1 || !info.operations?.upload || !info.operations?.thumbnail) return null;
  const known = (value, options) => options.includes(value) ? value : 'unknown';
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1000 ? n : null;
  const bounded = (candidate, shape) => typeof candidate === 'string' && candidate.length <= 40 && shape.test(candidate) ? candidate : 'unknown';
  const operation = row => ({
    successes: count(row.successes),
    failures: count(row.failures),
    last_failure: row.last_failure && typeof row.last_failure === 'object' ? {
      category: known(row.last_failure.category, ['offline', 'timeout', 'rate_limited', 'expired_reference', 'refused']),
      elapsed: known(row.last_failure.elapsed, ['under_1s', '1s_to_10s', '10s_or_more']),
      source_size: known(row.last_failure.source_size, ['small', 'medium', 'large']),
      // The category says "refused"; this says which refusal, which is the
      // difference between a report that can diagnose the fault and one that
      // only counts it. It is masked on the way in and again here.
      chat: typeof row.last_failure.chat === 'string' && /^[0-9a-f]{8}$/.test(row.last_failure.chat)
        ? row.last_failure.chat : '',
      bytes: Number.isSafeInteger(row.last_failure.bytes) && row.last_failure.bytes >= 0 && row.last_failure.bytes <= 1099511627776
        ? row.last_failure.bytes : 'unknown',
      error: typeof row.last_failure.error === 'string' && row.last_failure.error.trim()
        ? redactForPaste(row.last_failure.error).slice(0, 300) : '',
      // The code and name sit beside the text, never in place of it: a known
      // refusal is countable, and an unknown one still says what it was.
      ...supportRPC(row.last_failure),
    } : null,
  });
  const report = {
    version: bounded(info.version, /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/),
    revision: bounded(info.revision, /^[0-9a-f]{7,40}$/),
    build: known(info.build, ['revision', 'development']),
    platform: known(info.platform, ['windows', 'linux', 'darwin', 'freebsd']),
    connection: known(info.connection, ['ready', 'connecting', 'setup_needed', 'sign_in_needed', 'unavailable']),
    counts: info.counts ? { dialogs: count(info.counts.dialogs), peers: count(info.counts.peers) } : null,
    operations: {
      upload: operation(info.operations.upload),
      thumbnail: operation(info.operations.thumbnail),
    },
  };
  return t('Support report') + '\n' + JSON.stringify(report, null, 2);
}

function bindSupportView(root) {
  const review = $('#review-support-report', root);
  const copy = $('#copy-support-report', root);
  const preview = $('#support-report-preview', root);
  const status = $('#support-report-status', root);
  const logDetails = $('#private-log-details', root);
  const logOpt = $('#private-log-opt-in', root);
  const logCopy = $('#copy-private-log', root);
  const logStatus = $('#private-log-status', root);
  let revision = 0;
  let logRevision = 0;
  let reviewed = null;
  const capture = () => ({ scope: accountView.snapshot?.scope || '', owner: signedInAccount(), revision });
  const current = token => token.owner && token.owner === signedInAccount() &&
    token.scope === (accountView.snapshot?.scope || '') && token.revision === revision &&
    !accountView.changing && review.isConnected && $('#settings').open && !$('#settings-panel-updates').hidden;

  function resetReport() {
    reviewed = null;
    review.disabled = false;
    copy.disabled = true;
    preview.textContent = '';
    preview.hidden = true;
    status.textContent = '';
  }

  supportView = { invalidate() {
    revision++;
    resetReport();
    logOpt.checked = false;
    logCopy.disabled = true;
    logDetails.open = false;
    logStatus.textContent = '';
  } };

  review.addEventListener('click', async () => {
    revision++;
    resetReport();
    const token = capture();
    if (!current(token)) return;
    review.disabled = true;
    try {
      const info = await api('/api/support-report');
      if (!current(token)) return;
      const text = supportReportText(info);
      if (!text) throw new Error('unsupported report');
      reviewed = { token, text };
      preview.textContent = text;
      preview.hidden = false;
      copy.disabled = false;
    } catch (_) {
      if (current(token)) status.textContent = t('Support report unavailable. No private data was copied.');
    } finally {
      if (review.isConnected && token.revision === revision) review.disabled = false;
    }
  });

  copy.addEventListener('click', async () => {
    if (!reviewed || !current(reviewed.token)) return;
    const selected = reviewed;
    try {
      await navigator.clipboard.writeText(selected.text);
      if (current(selected.token)) status.textContent = t('Report copied.');
    } catch (_) {
      if (current(selected.token)) status.textContent = t('Could not copy. You can select the preview instead.');
    }
  });

  // Raw logs are a separate, explicit action; report review/copy never
  // fetches them, even when this local log option is checked.
  logDetails.addEventListener('toggle', () => {
    if (!logDetails.open) {
      logRevision++;
      logOpt.checked = false;
      logCopy.disabled = true;
    }
  });
  logOpt.addEventListener('change', () => {
    logRevision++;
    logCopy.disabled = !logOpt.checked;
  });
  logCopy.addEventListener('click', async () => {
    const token = capture();
    const logRequest = ++logRevision;
    const wanted = () => current(token) && logRequest === logRevision && logDetails.open && logOpt.checked;
    if (!wanted()) return;
    logCopy.disabled = true;
    try {
      const result = await api('/api/log');
      if (!wanted() || !Array.isArray(result?.lines)) return;
      await navigator.clipboard.writeText(result.lines.filter(line => typeof line === 'string').slice(-200).join('\n'));
      if (wanted()) logStatus.textContent = t('Private log copied.');
    } catch (_) {
      if (wanted()) logStatus.textContent = t('Could not copy the private log.');
    } finally {
      if (wanted()) logCopy.disabled = false;
    }
  });
}

/* ---------- privacy extras (ghost mode) ---------- */

// The core's answer, not the form control. The checkboxes in Settings are only
// filled when that dialog is opened, so reading them from the story prompt meant
// a person whose hide-read is on but who had not opened Settings this session
// got the prompt without the note - while the core still suppressed the receipt
// on the ordinary path. This is refreshed when the prompt opens, so it is the
// setting that applies rather than the setting that was last drawn.
let ghostState = { hide_online: false, hide_read: false, hide_typing: false };

async function loadGhost() {
  try {
    const g = await api('/api/ghost');
    ghostState = { hide_online: !!g.hide_online, hide_read: !!g.hide_read, hide_typing: !!g.hide_typing };
    $('#ghost-online').checked = !!g.hide_online;
    $('#ghost-read').checked = !!g.hide_read;
    $('#ghost-typing').checked = !!g.hide_typing;
  } catch (err) {
    toast(err.message, true);
  }
}

async function saveGhost() {
  const body = {
    hide_online: $('#ghost-online').checked,
    hide_read: $('#ghost-read').checked,
    hide_typing: $('#ghost-typing').checked,
  };
  try {
    await api('/api/ghost', { method: 'POST', body: JSON.stringify(body) });
    ghostState = { ...body };
  } catch (err) {
    toast(err.message, true);
    loadGhost();
  }
}


/* ---------- keeping what the other side deletes ---------- */

async function loadKeep() {
  try {
    const k = await api('/api/keep');
    $('#keep-deleted').checked = !!k.keep_deleted;
    $('#keep-edits').checked = !!k.keep_edits;
  } catch (err) {
    toast(err.message, true);
  }
}

async function saveKeep() {
  const body = {
    keep_deleted: $('#keep-deleted').checked,
    keep_edits: $('#keep-edits').checked,
  };
  try {
    await api('/api/keep', { method: 'POST', body: JSON.stringify(body) });
  } catch (err) {
    toast(err.message, true);
    loadKeep();
  }
}


/* ---------- local premium look ---------- */

// The badge is the whole feature. Nothing here talks to Telegram, and the
// switch says so in its own words.
function applyPremiumChip(on) {
  state.premiumOn = !!on;
  const el = $('#btn-me');
  if (!el) return;
  let chip = $('#premium-chip');
  if (!chip) {
    chip = document.createElement('span');
    chip.className = 'premium-chip';
    chip.id = 'premium-chip';
    chip.textContent = t('Premium');
    el.appendChild(chip);
  }
  chip.hidden = !on;
}

async function loadPremium() {
  try {
    const p = await api('/api/premium');
    $('#premium-look').checked = !!p.enabled;
    applyPremiumChip(!!p.enabled);
  } catch (err) {
    toast(err.message, true);
  }
}

async function savePremium() {
  const enabled = $('#premium-look').checked;
  try {
    await api('/api/premium', { method: 'POST', body: JSON.stringify({ enabled }) });
    applyPremiumChip(enabled);
  } catch (err) {
    toast(err.message, true);
    loadPremium();
  }
}

/* ---------- live events ---------- */

// One place where a pushed update is applied, whether it arrived over the
// shell's pipe or over server-sent events in standalone mode.
function handleEvent(name, payload) {
  switch (name) {
    case 'outgoing_call':
      callPhase(payload);
      break;
    case 'sessions_connection': {
      invalidateAccountSessions();
      if ($('#settings').open && $('#settings-tab-account').getAttribute('aria-selected') === 'true') {
        void loadAccountSessions();
      }
      break;
    }
    case 'state': {
      const wasReady = state.status && state.status.state === 'ready';
      const previousSupportOwner = signedInAccount();
      state.status = payload;
      if (signedInAccount() !== previousSupportOwner) {
        sharedMedia?.close(false);
        if (vaultIndexView) closeVault();
        clearStoriesView();
        endOutgoingCall();
        invalidateAccountSessions();
        cancelUnknownChatRefresh();
        closeScheduled();
        closeViewer(false);
        // The header menu's target names the account as well as the chat, so a
        // ready status for another account leaves it open with dead items.
        closeChatHeaderMenu(false);
        invalidateSupportView();
        closeFolderPreview();
        retireNotifications();
        clearTypingPeers();
        // What a gif was paused at belongs to the account that paused it.
        animChoices.clear();
      }
      paintOutgoingCallControls(peerOf(state.active));
      if (channelJoin && !channelJoinCurrent(channelJoin)) closeChannelJoin();
      $('#sync-dot').classList.toggle('off', payload.state !== 'ready');
      if (myProfileEdit && !myProfileCurrent(myProfileEdit)) clearMyProfile();
      renderLogin(payload);
      if (peerProfileView && !peerProfileCurrent(peerProfileView)) closePeerProfile();
      if (chatInvite && !chatInvite.current()) closeChatInvite();
      if (folderAdd && !folderAdd.current()) closeFolderAdd();
      if (payload.state === 'ready' && !wasReady) enterApp();
      else if (payload.state === 'ready' && signedInAccount() !== previousSupportOwner) void loadStories();
      if (payload.state !== 'ready') {
        clearStoriesView();
        cancelUnknownChatRefresh();
        pendingDialogSnapshot = null;
        if (wasReady) { state.peers = {}; resetConversation(); resetCustomEmojiCache(); }
        else discardAttachment();
        state.dialogs = [];
        state.messages = [];
      }
      break;
    }
    case 'stories':
      void loadStories();
      break;
    case 'dialogs':
      // The sync itself publishes this event, even for an empty account.
      refreshDialogs(false);
      break;
    case 'download':
      applyDownloadEvent(payload);
      break;
    case 'folders': {
      const session = state.status?.self?.id;
      api('/api/dialogs').then((data) => {
        if (state.status?.state !== 'ready' || state.status?.self?.id !== session) return;
        if (Object.hasOwn(data, 'chat_folders')) {
          applyChatFolders(data.chat_folders);
          renderDialogs();
        }
      }).catch(() => {}); // Keep the usable cached tabs on a transient error.
      break;
    }
    case 'dialog_meta': {
      // A confirmation that lands while a whole snapshot is in flight is
      // recorded, because the snapshot rebuilds every row from the reply and
      // would otherwise put back the count it read before the read happened.
      if (!payload?.provisional_read && pendingDialogSnapshot?.current()) {
        pendingDialogSnapshot.journal.push({ read: payload });
      }
      applyDialogMeta(payload);
      break;
    }
    case 'service_added':
    case 'service_updated':
    case 'message': {
      const msg = payload?.message;
      if (!msg || !payload.peer_key || msg.peer_key !== payload.peer_key ||
          !Number.isSafeInteger(msg.msg_id) || msg.msg_id <= 0 || hiddenTimedService(msg)) break;
      if (name !== 'message' && msg.media_kind !== 'service') break;
      const edited = name === 'service_updated' || payload.edited === true;
      if (msg.peer_key === state.active) {
        state.pendingHistory?.push({ message: msg, edited });
        appendMessage(msg, edited);
      }
      // Two numbers, so a delay names its side rather than being guessed at:
      // the core's lag from Telegram's own timestamp on the message, and the gap
      // from the core seeing it to this window handling it. Nothing here delays
      // or retries anything; it only records what happened.
      if (Number.isFinite(payload.lag_ms) || Number.isFinite(payload.received_at)) {
        const now = Date.now();
        // A ring, not a single value: an intermittent delay is exactly the kind
        // that a last-value-only record has already overwritten by the time
        // anyone looks. The last twenty arrivals are kept.
        const samples = Array.isArray(window.__unoLatency) ? window.__unoLatency : [];
        samples.push({
          msgID: msg.msg_id,
          peerKey: msg.peer_key,
          telegramToCoreMs: Number.isFinite(payload.lag_ms) ? payload.lag_ms : null,
          coreToPageMs: Number.isFinite(payload.received_at) ? now - payload.received_at : null,
          at: now,
        });
        while (samples.length > 20) samples.shift();
        window.__unoLatency = samples;
      }
      // A message landing while the reader is in a historical view (an unread
      // jump, a linked post or a search hit) is not on screen: it belongs on
      // the badge until the chat is actually read to the bottom, the same as a
      // message in a chat that is not open. In an ordinary view of the chat the
      // reader sees it at once, so it is not unread.
      const historicalView = state.active && state.active === msg.peer_key &&
        state.searchTarget > 0 && !msg.out && !edited;
      const change = { msg, edited, unread: !msg.out && (msg.peer_key !== state.active || historicalView) };
      // Told once, and only for a chat that is not already on screen in
      // front of the person.
      if (!edited) notifyOfMessage(msg);
      if (pendingDialogSnapshot?.current()) pendingDialogSnapshot.journal.push({ change });
      if (applyDialogMessage(change)) {
        sortDialogActivity();
        renderDialogs();
      } else if (!state.dialogs.some((d) => d.peer.key === msg.peer_key)) {
        // A message for a chat the list has never loaded: there is no row to
        // patch, and patching cannot create one, so the chat would stay
        // invisible until something else refreshed the list. Ask for it now.
        requestUnknownChatRefresh();
      }
      break;
    }
    case 'message_views': {
      // A channel post's view counter moved. Only the counter is repainted in
      // place: replacing the whole bubble would interrupt a video or audio
      // player the reader has open in that message.
      const key = payload?.peer_key, id = Number(payload?.msg_id), views = Number(payload?.views);
      if (!key || !Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(views) || views <= 0) break;
      const last = state.dialogs.find((d) => d.peer.key === key)?.last;
      if (last && last.msg_id === id) last.views = Math.max(Number(last.views) || 0, views);
      if (key !== state.active || accountView.changing) break;
      const at = state.messages.findIndex((m) => m.msg_id === id && m.peer_key === key);
      if (at < 0) break;
      const previous = state.messages[at];
      if (views <= (Number(previous.views) || 0)) break;
      const next = { ...previous, views };
      state.messages[at] = next;
      state.pendingHistory?.push({ message: next, edited: true });
      const row = $('#messages').querySelector(`.msg[data-id="${CSS.escape(String(id))}"]`);
      for (const meta of row ? row.querySelectorAll('.meta') : []) meta.innerHTML = tickFor(next);
      break;
    }
    case 'message_gone': {
      // Telegram's own copy replaced the one we put on screen locally.
      if (payload && payload.peer_key === state.active) {
        state.pendingHistory?.push({ ids: [payload.msg_id] });
        state.messages = state.messages.filter((m) => m.msg_id !== payload.msg_id);
        renderMessages();
      }
      break;
    }
    case 'core_exit': {
      endOutgoingCall();
      cancelUnknownChatRefresh();
      ++linkNavigation;
      closeChannelJoin();
      closeChatInvite();
      closeFolderAdd();
      closePeerProfile();
      if (myProfileEdit) clearMyProfile();
      // One sentence, one cause, one action. The shell sends the exit code and
      // the log tail, because the core is gone and cannot be asked.
      const code = payload && payload.exit_code ? ` (exit code ${payload.exit_code})` : '';
      state.coreExit = payload || {};
      // Put the last thing the core said on the card, so a screenshot alone
      // carries the reason.
      const lines = (payload && payload.lines) || [];
      const last = lines.length ? String(lines[lines.length - 1]).slice(0, 300) : '';
      const detail = last ? ` Last line of its log: ${last}` : '';
      bootFailed(new Error(`Uno's background process stopped${code}.${detail}`));
      break;
    }
    case 'notice':
      if (payload?.kind === 'catch-up-fallback') {
        // A refresh that worked says nothing: it closed the gaps that made it
        // necessary. One that could not finish is worth a line, and the line is
        // the page's own so it can be read in the reader's language.
        //
        // A chat list that came back over history that did not is its own case.
        // The list is current, so the failure line would be false, and silence
        // would claim a catch-up that did not finish. It gets one sentence that
        // says exactly which half is current.
        if (payload.outcome === 'failed') toast(t('Uno couldn’t refresh your chat list.'), true);
        if (payload.outcome === 'partial') {
          toast(t('Uno refreshed your chat list, but some older messages may not be there.'), true);
        }
        break;
      }
      if (payload && payload.text) toast(payload.text, true);
      break;
    case 'peer_deleted':
      showDeletedPeer(payload?.peer_key || '');
      break;
    case 'dialog_cleared':
      if (payload?.peer_key) {
        if (state.active === payload.peer_key) void openPeer(payload.peer_key);
        const row = state.dialogs.find((entry) => entry.peer.key === payload.peer_key);
        if (row) {
          row.dialog.unread = 0;
          row.dialog.unread_mark = false;
          row.dialog.top_message = 0;
          row.dialog.read_inbox = 0;
          row.dialog.read_outbox = 0;
          row.last = null;
          renderDialogs();
        }
      }
      break;
    case 'dialog_removed': {
      const key = payload?.peer_key;
      if (!key) break;
      const before = state.dialogs.length;
      state.dialogs = state.dialogs.filter((entry) => entry.peer.key !== key);
      delete state.peers[key];
      if (state.active === key) {
        resetConversation();
        $('#chat-pane').hidden = true;
        $('#empty-chat').hidden = false;
        $('#app').classList.remove('reading');
      }
      if (state.dialogs.length !== before) renderDialogs();
      break;
    }
    case 'reset':
      clearStoriesView();
      cancelUnknownChatRefresh();
      retireNotifications();
      clearTypingPeers();
      pendingDialogSnapshot = null;
      state.dialogs = [];
      state.peers = {};
      state.folder = 'all';
      state.folderAccount = null;
      applyChatFolders(null);
      resetConversation();
      renderDialogs();
      break;
    case 'delete': {
      const ids = (payload && payload.ids) || [];
      if (!ids.length) break;
      const serviceOnly = payload.service_only === true;
      if (serviceOnly) {
        if (!payload.peer_key) break;
        for (const id of ids) {
          if (Number.isSafeInteger(id) && id > 0) state.hiddenTimedServices.add(`${payload.peer_key}/${id}`);
        }
        // Timed services cannot remain in another chat's preview or in the
        // notification panel. The same guard filters older in-flight reads.
        const row = state.dialogs.find((d) => d.peer.key === payload.peer_key);
        if (hiddenTimedService(row?.last)) {
          row.last = null;
          renderDialogs();
          requestUnknownChatRefresh();
        }
        const before = state.notifications.length;
        state.notifications = state.notifications.filter((n) =>
          !(n.service && n.peer_key === payload.peer_key && ids.includes(n.msg_id)));
        if (state.notifications.length !== before) {
          renderNotificationBadge();
          if ($('#notifications').open) openNotifications();
        }
        if (payload.peer_key === state.active) {
          state.messages = state.messages.filter((m) => !hiddenTimedService(m));
          renderMessages();
        }
        break;
      }
      // A delete without a peer only applies to the common ID sequence.
      // Channels and supergroups can have an unrelated message with that ID.
      if (payload.peer_key ? payload.peer_key !== state.active : !/^(user|chat):/.test(state.active)) break;
      state.pendingHistory?.push({ ids, kept: payload.kept });
      noteOlderDeletion(ids, payload.kept);
      if (payload.kept) {
        // Keeping deleted messages is on: the message stays and says it was
        // deleted. Nothing else about it changes.
        for (const m of state.messages) {
          if (ids.includes(m.msg_id)) m.deleted = true;
        }
      } else {
        state.messages = state.messages.filter((m) => !ids.includes(m.msg_id));
      }
      if (state.active) renderMessages();
      break;
    }
    case 'read': {
      if (!payload?.peer_key) break;
      updateReadOutbox(payload.peer_key, payload.max_id);
      if (payload.peer_key === state.active && state.messages.length) {
        for (const tick of $$('#messages .tick:not(.read)')) {
          const id = Number(tick.closest('.msg')?.dataset.id);
          if (id > 0 && id <= state.readOutbox) {
            tick.classList.add('read');
            tick.title = t('Read');
            tick.textContent = '✓✓';
          }
        }
      }
      break;
    }
    case 'typing':
      noteTypingPeer(payload?.peer_key, payload?.user_key, payload?.action);
      break;
    case 'status': {
      if (!payload) break;
      const peer = state.peers[payload.peer_key];
      if (peer && !isDeletedPeer(peer)) { peer.status = payload.status; peer.status_at = payload.status_at; }
      if (state.active === payload.peer_key) {
        const p = peerOf(state.active);
        if (p) $('#chat-sub').textContent = peerSubtitle(p);
      }
      break;
    }
  }
}

function connectEvents() {
  // In the packaged app the shell pushes events over its pipe; there is no
  // server to subscribe to.
  if (useBridge()) return;
  const src = new EventSource('/api/events');
  for (const name of ['state', 'sessions_connection', 'outgoing_call', 'dialogs', 'folders', 'dialog_meta', 'dialog_cleared', 'dialog_removed', 'message', 'message_views', 'service_added', 'service_updated', 'message_gone', 'notice', 'peer_deleted', 'reset', 'delete', 'read', 'typing', 'status', 'download', 'stories']) {
    src.addEventListener(name, (e) => {
      let payload = null;
      try { payload = JSON.parse(e.data); } catch (err) { payload = null; }
      handleEvent(name, payload);
    });
  }
  src.onerror = () => { $('#sync-dot').classList.add('off'); };
}

// A failure to load chats is shown, never swallowed: an empty list that hides
// its own cause looks like an account with no messages.
function showListBanner(text, retryable) {
  const banner = $('#list-banner');
  banner.hidden = false;
  banner.classList.toggle('error', !!retryable);
  $('#list-banner-text').textContent = text;
  $('#list-retry').hidden = !retryable;
}

function hideListBanner() {
  $('#list-banner').hidden = true;
}

function sortDialogActivity() {
  state.dialogs.sort((a, b) => (Number(!!b.dialog.pinned) - Number(!!a.dialog.pinned)) ||
    ((b.dialog.order_ts || 0) - (a.dialog.order_ts || 0)));
}

// First messages for unknown peers are already in the core. Coalesce list
// reads, but keep an arrival that the current snapshot may not contain.
const UNKNOWN_CHAT_REFRESH_MS = 5000;
let unknownChatRefresh = null;

function cancelUnknownChatRefresh() {
  if (unknownChatRefresh?.timer != null) clearTimeout(unknownChatRefresh.timer);
  unknownChatRefresh = null;
}

function requestUnknownChatRefresh() {
  const scope = chatMenuScope(), account = signedInAccount();
  if (!scope || !account || accountView.changing) return;
  if (unknownChatRefresh?.scope !== scope || unknownChatRefresh?.account !== account) {
    cancelUnknownChatRefresh();
    unknownChatRefresh = { scope, account, busy: false, queued: false, timer: null, nextAt: 0, retry: 0 };
  }
  const job = unknownChatRefresh;
  job.queued = true;
  job.retry = 1;
  flushUnknownChatRefresh(job);
}

function flushUnknownChatRefresh(job) {
  const current = () => unknownChatRefresh === job && !accountView.changing &&
    job.scope === chatMenuScope() && job.account === signedInAccount();
  if (!current() || !job.queued || job.busy || job.timer !== null) return;
  const wait = job.nextAt - Date.now();
  if (wait > 0) {
    job.timer = setTimeout(() => {
      job.timer = null;
      flushUnknownChatRefresh(job);
    }, wait);
    return;
  }
  const retry = job.retry;
  job.queued = false;
  job.busy = true;
  job.nextAt = Date.now() + UNKNOWN_CHAT_REFRESH_MS;
  const finish = loaded => {
    job.busy = false;
    if (!current()) return;
    // A newer arrival already owns a trailing read. Otherwise retry a failed
    // or superseded snapshot once, without starting a permanent poll.
    if (!loaded && !job.queued && retry > 0) {
      job.queued = true;
      job.retry = retry - 1;
    }
    flushUnknownChatRefresh(job);
  };
  void fetchDialogSnapshot(current).then(finish, () => finish(false));
}

// applyDialogMeta applies one confirmed change to a chat row: a read cursor, an
// unread count, a folder, a mute or a pin. It is applied from the event and
// again from a snapshot that was already in flight when the event landed, so it
// has to be idempotent: every field is compared before it is written.
function applyDialogMeta(payload) {
  const d = state.dialogs.find((row) => row.peer.key === payload?.peer_key)?.dialog;
  if (!d) return;
  if (payload.provisional_read) {
    // Viewport progress from an unread jump, local only: it never moves the
    // confirmed cursor or the badge. Telegram's own read update (the plain
    // dialog_meta below) is the only thing that clears or recounts unread.
    if (!signedInAccount() || accountView.changing) return;
    if (telegramCursor(payload.read_provisional) &&
        payload.read_provisional > (d.read_provisional || 0)) {
      d.read_provisional = payload.read_provisional;
    }
    return;
  }
  // A message can arrive between the read and its confirmation, which puts our
  // copy of the chat past the confirmed cursor. The confirmation still owns the
  // cursor: dropping it whole is what made the badge ratchet, because every
  // later arrival was counted against a cursor that never moved. It does not
  // own the count for messages past its limit where the page counted those
  // arrivals as unread, so there the count stands until Telegram reports one.
  let countedPastLimit = false;
  let cachedCoversTop = true;
  let afterLimit = 0;
  if (payload.read_through != null) {
    const limit = payload.read_through;
    if (!signedInAccount() || accountView.changing || !telegramCursor(limit)) return;
    // Older builds used local placeholder IDs as real dialog cursors.
    if (d.top_message > 2147483647) d.top_message = limit;
    if (d.read_inbox > 2147483647) d.read_inbox = 0;
    // A confirmation for message X marks read everything up to X and nothing
    // after it, whatever the chat is doing. The count stands while anything we
    // hold is newer than X, and falls to the confirmation's own count only when
    // it covers the newest thing we know about.
    const after = state.active === payload.peer_key
      ? state.messages.filter(m => m.peer_key === payload.peer_key && !m.out && !m.deleted && m.msg_id > limit && m.msg_id <= 2147483647).length
      : 0;
    countedPastLimit = d.top_message > limit || after > 0;
    afterLimit = after;
    // The count may only be replaced by something we can actually see: the
    // messages past the cursor, or a cache that holds the chat's newest message
    // and can therefore answer a zero honestly. Where neither holds - a send
    // still in flight with its placeholder id, a page that has not loaded the
    // arrival yet - a recount would answer zero and drop a badge the
    // confirmation never covered, which is the ratchet in the other direction.
    cachedCoversTop = state.messages.some(m => m.peer_key === payload.peer_key && m.msg_id === d.top_message);
  }
  if (payload.read_inbox != null && payload.read_inbox < (d.read_inbox || 0)) return;
  const readBefore = d.read_inbox || 0;
  const boundaryBefore = state.active === payload.peer_key && hasUnreadBoundary();
  // A cursor advance still retires notifications. Only a change visible
  // in the list or its filters needs to reconcile the rows.
  let listChanged = false;
  for (const name of ['folder', 'unread_mark', 'read_inbox', 'unread', 'mute_until']) {
    if (!Object.hasOwn(payload, name) || d[name] === payload[name]) continue;
    if (name === 'unread' && countedPastLimit) {
      // The confirmation covers up to its own id; the badge is what came after.
      // Where the chat is not the open one there is nothing cached to count, so
      // the count it carried stands and the next snapshot settles it, and the
      // same is true of an open chat whose cache does not reach its newest row.
      if (state.active === payload.peer_key && (afterLimit > 0 || cachedCoversTop)) d.unread = afterLimit;
      continue;
    }
    d[name] = payload[name];
    if (name !== 'read_inbox') listChanged = true;
  }
  if (Object.hasOwn(payload, 'pinned_message')) {
    d.pinned_message = payload.pinned_message;
    if (state.active === payload.peer_key) renderPinnedBar();
  }
  // The core has confirmed the read cursor, which is the only thing that
  // makes the toast stale. A navigation that never loaded changes nothing.
  if ((d.read_inbox || 0) > readBefore) withdrawShellToast(payload.peer_key, d.read_inbox);
  // A confirmed cursor is at least as far as provisional viewport progress.
  if ((d.read_inbox || 0) > (d.read_provisional || 0)) d.read_provisional = d.read_inbox;
  confirmChannelFinalRead(payload, d);
  if (listChanged) renderDialogs();
  // The divider above the first unread message is drawn from the chat's own
  // cursor, which only the history reply used to write. A confirmed read is the
  // same fact, so the divider follows it instead of staying where it was.
  const observedFloor = payload.read_inbox === 0 || telegramCursor(payload.read_inbox) > 0;
  if (state.active === payload.peer_key && ((d.read_inbox || 0) > (state.readInbox || 0) ||
      (!state.readInboxKnown && observedFloor && d.read_inbox === state.readInbox))) {
    state.readInbox = d.read_inbox;
    state.readInboxKnown = telegramCursor(d.read_inbox) > 0 || (observedFloor && d.read_inbox === 0);
    renderMessages();
  } else if (state.active === payload.peer_key && boundaryBefore !== hasUnreadBoundary()) {
    renderMessages();
  }
}

function applyDialogMessage({ msg, edited, unread }) {
  const row = state.dialogs.find((d) => d.peer.key === msg.peer_key);
  if (!row) return false;
  if (!telegramCursor(msg.msg_id) || hiddenTimedService(msg)) return false;
  const top = Math.max(telegramCursor(row.dialog.top_message), telegramCursor(row.last?.msg_id));
  if (edited || msg.msg_id <= top) {
    // Edits/replays can refresh the exact latest preview only. They cannot
    // move a chat or create any unread work for the reader.
    if (row.last?.msg_id > 2147483647) return false;
    const previousEdit = row.last?.edit_ts || 0;
    const nextEdit = msg.edit_ts || 0;
    if (msg.msg_id !== top || nextEdit < previousEdit ||
        (row.last?.msg_id === top && staleCallUpdate(row.last, msg)) ||
        (!edited && row.last?.msg_id === top && nextEdit === previousEdit)) return false;
    row.last = msg;
    return true;
  }
  row.last = msg;
  row.dialog.top_message = msg.msg_id;
  row.dialog.order_ts = Math.max(row.dialog.order_ts || 0, msg.ts || 0);
  if (unread && msg.msg_id > telegramCursor(row.dialog.read_inbox)) row.dialog.unread = (row.dialog.unread || 0) + 1;
  return true;
}

function applyDialogs(data, changes = []) {
  const boundaryBefore = hasUnreadBoundary();
  // Overlapping pages must not give a peer two rows. Events and the
  // keyboard both address the first occurrence of a peer in the snapshot.
  const seen = new Set();
  const dialogs = (data.dialogs || []).filter(({ peer }) => {
    if (seen.has(peer.key)) return false;
    seen.add(peer.key);
    return true;
  });
  // The snapshot can arrive before the matching live event. Patch any
  // visible identity before caching the tombstone and redrawing the list.
  for (const { peer } of dialogs) {
    if (isDeletedPeer(peer)) showDeletedPeer(peer.key, false);
  }
  // Sender labels are a preview-only hint. A partial label must not overwrite
  // a complete peer already fetched by a profile or an open conversation. A
  // timed service message is dropped from the preview but its sender still
  // resolves, so the row and the chat agree once the notice expires.
  state.dialogs = dialogs.map(d => {
    const last = hiddenTimedService(d.last) ? null : d.last;
    const key = last?.sender_key;
    const speaker = key && data.senders?.[key];
    if (speaker?.key === key && isDeletedPeer(speaker)) showDeletedPeer(key, false);
    return { ...d, last, peer: rememberPeer(d.peer), speaker: speaker?.key === key ? speaker : null };
  });
  if (scheduledView && !scheduledCurrent(scheduledView)) closeScheduled();
  let activityChanged = false;
  for (const change of changes) activityChanged = applyDialogMessage(change) || activityChanged;
  if (activityChanged) sortDialogActivity();
  if (state.status?.state === 'ready' && Object.hasOwn(data, 'chat_folders')) applyChatFolders(data.chat_folders);
  renderDialogs();
  if (boundaryBefore !== hasUnreadBoundary()) renderMessages();
}

let pendingDialogSnapshot = null;

async function fetchDialogSnapshot(stillCurrent = () => true) {
  const scope = chatMenuScope();
  const current = () => state.status?.state === 'ready' && !accountView.changing && chatMenuScope() === scope;
  if (!current() || !stillCurrent()) return false;
  const request = { current, journal: [] };
  pendingDialogSnapshot = request;
  try {
    const data = await api('/api/dialogs');
    if (pendingDialogSnapshot !== request || !current() || !stillCurrent()) return false;
    // A reply can contain the same arrival; top_message makes replay idempotent.
    // Everything that landed while this reply was in flight is replayed in the
    // order it happened, from one journal: a read that arrived before a message
    // has to be applied before it. Replaying all messages and then all reads
    // invented an order the reader never had, and a read that was already
    // behind an arrival then looked like it covered it - or, with a badge
    // counted past the cursor, like it never happened at all.
    applyDialogs(data);
    let activityChanged = false;
    for (const entry of request.journal) {
      if (entry.read) { applyDialogMeta(entry.read); continue; }
      activityChanged = applyDialogMessage(entry.change) || activityChanged;
    }
    if (activityChanged) { sortDialogActivity(); renderDialogs(); }
    return true;
  } catch (err) {
    if (pendingDialogSnapshot !== request || !current() || !stillCurrent()) return false;
    throw err;
  } finally {
    if (pendingDialogSnapshot === request) pendingDialogSnapshot = null;
  }
}

async function refreshDialogs(syncIfEmpty = true) {
  try {
    if (!await fetchDialogSnapshot()) return;
    if (!state.dialogs.length && syncIfEmpty) {
      await loadChats();
    } else {
      hideListBanner();
    }
  } catch (err) {
    showListBanner(t('Your chats did not load:') + ' ' + err.message, true);
  }
}

// loadChats asks the core to pull the chat list now, retries a couple of times,
// and says what happened when it cannot.
async function loadChats(attempt = 1) {
  const scope = chatMenuScope();
  const current = () => state.status?.state === 'ready' && !accountView.changing && chatMenuScope() === scope;
  if (!current()) return;
  showListBanner(attempt === 1 ? t('Loading your chats…') : t('Still loading your chats…'), false);
  try {
    await api('/api/sync', { method: 'POST', body: '{}' });
    if (!await fetchDialogSnapshot(current)) return;
    if (!state.dialogs.length) {
      showListBanner(t('Telegram says this account has no chats yet.'), false);
      return;
    }
    hideListBanner();
  } catch (err) {
    if (!current()) return;
    if (attempt < 3) {
      setTimeout(() => { if (current()) loadChats(attempt + 1); }, 2000);
      return;
    }
    showListBanner(t('Your chats did not load:') + ' ' + err.message, true);
  }
}

async function enterApp() {
  const account = state.status?.self?.id ?? null;
  // The flood wait belongs to the account that earned it. A different account
  // must not inherit the previous one's countdown, and its timer must not
  // resume a search from a session that has gone. This is the one place a
  // session is adopted, so it is the one place the wait is dropped; a reconnect
  // with the same account keeps the wait it is still serving.
  if (state.worldAccount !== account) {
    state.worldAccount = account;
    clearWorldWait();
  }
  if (state.folderAccount !== account) {
    state.folderAccount = account;
    state.folder = 'all';
    applyChatFolders(null);
    resetCustomEmojiCache();
  }
  $('#boot').hidden = true;
  $('#login').hidden = true;
  $('#app').hidden = false;
  // Signed in: the empty pane says what to do next, not that you are signed out.
  $('#empty-chat-copy').textContent = t('Choose a chat on the left to start reading.');
  if (state.status?.self) {
    const name = [state.status.self.first_name, state.status.self.last_name].filter(Boolean).join(' ') || t('You');
    const el = $('#btn-me');
    const key = 'user:' + state.status.self.id;
    if (avatarAccount !== key) {
      avatarAccount = key;
      avatarCache.clear();
    }
    let face = el.querySelector('.sidebar-avatar');
    if (!face) {
      face = document.createElement('span');
      face.className = 'sidebar-avatar';
      face.setAttribute('aria-hidden', 'true');
      el.prepend(face);
    }
    face.dataset.avatar = key;
    if (face.dataset.avatarShown !== key) face.textContent = initials(name);
    face.style.cssText = avatarStyle(key);
    const nameLabel = $('#sidebar-name');
    if (nameLabel) nameLabel.textContent = name;
    hydrateAvatar(face, true);
    applyPremiumChip(!!state.premiumOn);
  }
  await refreshDialogs();
  void loadStories();
  try { state.about = await api('/api/about'); } catch (e) {}
  unoUpdates.start(state.about?.version);
  // The local premium badge is drawn from the stored choice at startup, not only
  // when Settings is opened.
  loadPremium();
}

/* ---------- links ---------- */

// A link inside a conversation either names a Telegram chat or belongs to the
// user's browser. Nothing is ever loaded into the app window.
let linkNavigation = 0;
let chatInvite = null;
const linkConfirmations = {
  install_pack: 'Install this Telegram sticker or emoji pack?',
};
const inviteJoinFailed = 'Could not confirm the join. Check your chats before trying again.';
// The core's own sentence for a folder link that has nothing left to join. It
// is matched, not printed blind: a link that is gone has to stop the dialog
// offering to add anything, which is what it did while the reason was only a
// toast that vanished.
const folderLinkGone = 'This folder link is not available any more.';
const inviteErrors = new Set([
  'Telegram could not check this invite.',
  'This Telegram invite is invalid or has expired.',
  'This invite needs a Telegram step Uno does not support.',
  'Uno does not support joining with a Telegram Stars subscription.',
  'This invite changed. Close this card and open the link again.',
  inviteJoinFailed,
]);

function closeChatInvite(restore = false) {
  const view = chatInvite;
  if (!view) return;
  chatInvite = null;
  $('#chat-invite').close();
  for (const id of ['name', 'kind', 'description', 'status']) $('#chat-invite-' + id).textContent = '';
  if (restore && view.current()) {
    (view.origin?.isConnected ? view.origin : $('#messages')).focus({ preventScroll: true });
  }
}

function showChatInvite(preview, route, current, origin) {
  if (typeof preview?.title !== 'string' || !['channel', 'group'].includes(preview.type) ||
      typeof preview.request_needed !== 'boolean') {
    toast(t('Telegram could not check this invite.'), true);
    return;
  }
  const dialog = $('#chat-invite');
  chatInvite = { preview, route, current, origin, sent: false };
  const kind = t(preview.type === 'channel' ? 'Telegram channel' : 'Telegram group');
  // A scam or fake badge is the reason this screen exists: an invite for one
  // must never look like an invite for the other.
  const badge = (id, on, text) => {
    const el = $(id);
    if (!el) return;
    el.hidden = !on;
    el.textContent = on ? t(text) : '';
  };
  badge('#chat-invite-verified', preview.verified === true, 'Verified');
  badge('#chat-invite-scam', preview.scam === true, 'Scam');
  badge('#chat-invite-fake', preview.fake === true, 'Fake');
  const people = Number(preview.participants) || 0;
  badge('#chat-invite-participants', people > 0,
    people === 1 ? '1 member' : '{count} members'.replace('{count}', String(people)));
  $('#chat-invite').classList.toggle('warned', preview.scam === true || preview.fake === true);
  $('#chat-invite-title').textContent = t('Telegram invite');
  $('#chat-invite-name').textContent = preview.title || kind;
  $('#chat-invite-kind').textContent = kind;
  $('#chat-invite-kind').hidden = !preview.title;
  $('#chat-invite-description').textContent = t(preview.request_needed
    ? 'An admin must approve your request before you can open this chat.'
    : 'Join this chat with your current Telegram account.');
  const status = $('#chat-invite-status');
  status.textContent = '';
  status.removeAttribute('data-error');
  $('#chat-invite-cancel').textContent = t('Cancel');
  const join = $('#chat-invite-join');
  join.textContent = t(preview.request_needed ? 'Request to join' : 'Join');
  join.hidden = join.disabled = false;
  dialog.showModal();
  $('#chat-invite-cancel').focus({ preventScroll: true });
}

async function confirmChatInvite() {
  const view = chatInvite;
  if (!view || view.sent || !$('#chat-invite').open) return;
  if (!view.current()) { closeChatInvite(); return; }
  view.sent = true;
  const status = $('#chat-invite-status');
  const cancel = $('#chat-invite-cancel');
  $('#chat-invite-join').disabled = true;
  cancel.textContent = t('Close');
  cancel.focus({ preventScroll: true });
  status.textContent = t('Sending to Telegram… Closing this card will not cancel the request.');
  const current = () => chatInvite === view && view.current();
  try {
    const result = await view.route(true, view.preview);
    if (!current()) return;
    if (result?.kind === 'telegram' && result.peer) {
      // Telegram may say this account has already joined since the preview.
      closeChatInvite();
      await openTelegramLinkPeer(result);
      return;
    }
    if (result?.kind !== 'telegram') throw new Error(inviteJoinFailed);
    if (result.invite_status === 'pending') {
      status.textContent = t('Request sent. A Telegram admin needs to approve it.');
    } else if (result.invite_status === 'joined') {
      status.textContent = t('Joined on Telegram.');
      void refreshDialogs();
    } else {
      throw new Error(inviteJoinFailed);
    }
  } catch (err) {
    if (!current()) return;
    status.textContent = t(inviteErrors.has(err?.message) ? err.message : inviteJoinFailed);
    status.setAttribute('data-error', '');
  }
  if (current()) $('#chat-invite-join').hidden = true; // Never retry a submitted invite automatically.
}

// A public channel opened from a link is a preview until the person presses
// Join. The open itself never joins: it reads history and offers the button.
let channelJoin = null;

function channelJoinCurrent(view) {
  return view && view === channelJoin && !accountView.changing && view.account === signedInAccount() &&
    view.scope === chatMenuScope() && view.load === state.chatLoad && view.peer === state.active;
}

// The bar says "Join to post", so the composer must not take a message that
// Telegram would refuse. Locking it is part of showing the bar, not a separate
// state that could drift.
function setChannelJoinLock(locked) {
  const composer = $('#composer');
  const send = $('#btn-send');
  if (composer) composer.disabled = locked;
  if (send) send.disabled = locked;
}

function closeChannelJoin() {
  const view = channelJoin;
  channelJoin = null;
  setChannelJoinLock(false);
  const bar = $('#channel-join');
  if (!bar) return;
  bar.hidden = true;
  $('#channel-join-btn').disabled = false;
  $('#channel-join-btn').textContent = t('Join');
  if (view && view.status) view.status.textContent = '';
}

function showChannelJoin(view, title) {
  const bar = $('#channel-join');
  if (!bar || !channelJoinCurrent(view)) return;
  $('#channel-join-label').textContent = title || t('Public channel');
  const status = $('#channel-join-status');
  status.textContent = t(view.refusal || (view.pending ? 'Request sent. A Telegram admin needs to approve it.' :
    'You are previewing this channel. Join to post and to keep it in your chats.'));
  view.status = status;
  const button = $('#channel-join-btn');
  button.textContent = t(view.joinRequest ? 'Request to join' : 'Join');
  button.disabled = button.hidden = view.pending || !!view.refusal;
  bar.hidden = false;
  setChannelJoinLock(true);
}

async function joinPublicChannel(event) {
  const view = channelJoin;
  if (!event.isTrusted || !channelJoinCurrent(view) || !view.status || view.busy || view.joined || view.pending || view.refusal) return;
  view.busy = true;
  const button = $('#channel-join-btn');
  const hadFocus = document.activeElement === button;
  button.disabled = true;
  button.textContent = t('Joining…');
  view.status.textContent = t('Asking Telegram to join this channel…');
  try {
    const result = await api('/api/channel/join', { method: 'POST', body: JSON.stringify({ peer: view.peer }) });
    if (!channelJoinCurrent(view)) return;
    if (result?.ok !== true || result.peer !== view.peer || !['joined', 'pending'].includes(result.status)) {
      throw new Error('Could not join this channel. Try again.');
    }
    if (result.status === 'pending') {
      view.pending = true;
      view.status.textContent = t('Request sent. A Telegram admin needs to approve it.');
      if (hadFocus && [document.body, button].includes(document.activeElement)) {
        view.status.tabIndex = -1;
        view.status.focus({ preventScroll: true });
      }
      button.hidden = true;
      return; // Remain read-only: no unlock, dialog refresh, or further join.
    }
    view.joined = true;
    view.status.textContent = t('Joined on Telegram.');
    button.hidden = true;
    setChannelJoinLock(false);
    void refreshDialogs();
  } catch (err) {
    if (!channelJoinCurrent(view)) return;
    view.busy = false;
    let refusal = '';
    switch (err?.code) {
      case 'join_limit': refusal = 'You have reached your Telegram channel limit. Leave another chat first.'; break;
      case 'join_restricted': refusal = 'Telegram has restricted this account in this channel.'; break;
      case 'join_unconfirmed': refusal = 'Could not confirm membership. Reopen this channel to check.'; break;
      default:
        // Preserve the two safe channel errors from older cores, never arbitrary RPC diagnostics.
        if (['that chat is private', 'that chat cannot be opened from here'].includes(err?.message)) refusal = err.message;
    }
    view.refusal = refusal;
    view.status.textContent = t(refusal || 'Could not join this channel. Try again.');
    button.textContent = t(view.joinRequest ? 'Request to join' : 'Join');
    button.disabled = button.hidden = !!refusal;
    if (hadFocus && [document.body, button].includes(document.activeElement)) {
      if (view.refusal) view.status.tabIndex = -1;
      (view.refusal ? view.status : button).focus({ preventScroll: true });
    }
  }
}

// A folder link is not an invite and not a channel: it is a folder plus the
// chats it carries. Opening it reads that list; nothing is joined until the
// button says so, and only the rows left ticked are joined.
let folderAdd = null;

function closeFolderAdd() {
  const view = folderAdd;
  folderAdd = null;
  const dialog = $('#folder-add');
  if (!dialog) return;
  if (dialog.open) dialog.close();
  $('#folder-add-list').replaceChildren();
  $('#folder-add-status').textContent = '';
  $('#folder-add-status').removeAttribute('data-error');
  $('#folder-add-submit').disabled = false;
  if (view && view.origin?.isConnected) view.origin.focus({ preventScroll: true });
}

function folderAddRows() {
  return [...$('#folder-add-list').querySelectorAll('.folder-add-row[data-eligible="true"]')];
}

function folderAddSelected() {
  return folderAddRows().filter((row) => row.querySelector('input').checked)
    .map((row) => row.dataset.peer);
}

function folderAddCanOpen(view) {
  return view.folder.already && Number.isSafeInteger(view.folder.filter_id) && view.folder.filter_id > 0 &&
    state.chatFolders.filters.some(({ id }) => id === view.folder.filter_id);
}

function folderAddSync() {
  const view = folderAdd;
  if (!view) return;
  if (view.dead) {
    // The link is gone: nothing to count, nothing to select, nothing to add.
    $('#folder-add-count').hidden = true;
    $('#folder-add-toggle').hidden = true;
    $('#folder-add-submit').hidden = true;
    return;
  }
  const rows = folderAddRows();
  const chosen = folderAddSelected();
  const total = rows.length;
  const count = $('#folder-add-count');
  count.textContent = total === 1 ? t('1 chat to join') : t('{n} chats to join').replace('{n}', String(total));
  count.hidden = total === 0;
  const toggle = $('#folder-add-toggle');
  toggle.hidden = total === 0;
  toggle.disabled = view.sent;
  toggle.textContent = chosen.length === total ? t('Deselect All') : t('Select All');
  for (const row of rows) row.querySelector('input').disabled = view.sent;

  const submit = $('#folder-add-submit');
  if (total === 0 && view.folder.already) {
    submit.textContent = t('Open folder');
    submit.hidden = !folderAddCanOpen(view);
    submit.disabled = view.sent;
    return;
  }
  submit.hidden = false;
  submit.textContent = view.folder.already ? t('Add chats') : chosen.length === 0
    ? t('Add {name}').replace('{name}', view.folder.title)
    : t('Add {name} {n}').replace('{name}', view.folder.title).replace('{n}', String(chosen.length));
  submit.disabled = view.sent || chosen.length === 0;
}

function showFolderAdd(folder, route, current, origin) {
  if (!folder || typeof folder.title !== 'string' || !Array.isArray(folder.chats) ||
      (!folder.already && !folder.chats.length)) {
    toast(t('Telegram could not read this folder link.'), true);
    return;
  }
  const dialog = $('#folder-add');
  // The route only returns keys the live invite can supply as typed inputs.
  const eligible = new Set(Array.isArray(folder.eligible) ? folder.eligible : []);
  folderAdd = { folder, route, current, origin, sent: false };
  $('#folder-add-title').textContent = t('Add Folder');
  $('#folder-add-description').textContent = folder.already
    ? eligible.size ? t('New chats are available in {name}. Choose which ones to add.').replace('{name}', folder.title)
      : t('Already in your chat folders: {name}.').replace('{name}', folder.title)
    : t('Do you want to add the chat folder {name} and join its groups and channels?').replace('{name}', folder.title);
  const list = $('#folder-add-list');
  list.replaceChildren(...folder.chats.map((chat) => {
    const row = document.createElement('li');
    row.className = 'folder-add-row';
    row.dataset.peer = chat.peer;
    const canAdd = eligible.has(chat.peer) && !chat.joined;
    row.dataset.eligible = String(canAdd);
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = canAdd || !!chat.joined;
    input.disabled = !canAdd;
    input.id = 'folder-add-' + chat.peer.replace(':', '-');
    const label = document.createElement('label');
    label.htmlFor = input.id;
    const name = document.createElement('span');
    name.className = 'folder-add-name';
    name.dir = 'auto';
    name.textContent = chat.title;
    const meta = document.createElement('span');
    meta.className = 'folder-add-meta';
    meta.textContent = chat.joined ? t('Already added') : canAdd ? folderChatMeta(chat) : t('Not available');
    label.append(name, meta);
    row.append(input, label);
    return row;
  }));
  const status = $('#folder-add-status');
  status.textContent = !folder.already && eligible.size === 0 ? t('No chats are available to add from this folder link.') : '';
  status.removeAttribute('data-error');
  dialog.showModal();
  folderAddSync();
  const first = list.querySelector('input:not(:disabled)');
  (first || $('#folder-add-cancel')).focus({ preventScroll: true });
}

function folderChatMeta(chat) {
  if (!chat.subscribers) return chat.kind === 'user' ? t('contact') : '';
  const n = new Intl.NumberFormat(dateLocale()).format(chat.subscribers);
  if (chat.kind === 'channel') return t('{n} subscribers').replace('{n}', n);
  return t('{n} members').replace('{n}', n);
}

function toggleFolderAddAll() {
  if (!folderAdd?.current() || folderAdd.sent) return;
  const rows = folderAddRows();
  const allOn = rows.every((row) => row.querySelector('input').checked);
  rows.forEach((row) => { row.querySelector('input').checked = !allOn; });
  folderAddSync();
}

async function submitFolderAdd(event) {
  const view = folderAdd;
  if (!event.isTrusted || !view || view.sent || !view.current()) return;
  if (!folderAddRows().length && folderAddCanOpen(view)) {
    const tab = 'telegram:' + view.folder.filter_id;
    closeFolderAdd();
    state.folder = tab;
    renderDialogs();
    const chip = $$('.chip', $('#folders')).find(element => element.dataset.folder === tab);
    if (chip) {
      revealFolderChip($('#folders'), chip);
      chip.focus({ preventScroll: true });
    }
    return;
  }
  const peers = folderAddSelected();
  if (!peers.length) return;
  view.sent = true;
  const status = $('#folder-add-status');
  status.textContent = t('Asking Telegram to add this folder…') + ' ' + t('Closing this dialog won’t cancel an already sent request.');
  status.removeAttribute('data-error');
  folderAddSync();
  try {
    const result = await view.route(view.folder.slug, peers);
    if (folderAdd !== view || !view.current()) return;
    if (result?.ok !== true || !Number.isSafeInteger(result.joined) || result.joined > peers.length || result.joined < 0) {
      throw new Error('Could not add this folder. Try again.');
    }
    if (result.joined === 0) {
      status.textContent = t('No selected chats are still available. Reopen the link to check again.');
      return; // Without a new preview there is no selection to send again.
    }
    closeFolderAdd();
    toast(t(view.folder.already ? 'Chats added on Telegram.' : 'Folder added on Telegram.') +
      (result.joined < peers.length ? ' ' + t('Some selected chats were no longer available.') : ''));
    void refreshDialogs();
  } catch (err) {
    if (folderAdd !== view || !view.current()) return;
    view.sent = false;
    const reason = String(err?.message || '');
    if (reason === folderLinkGone) {
      // The link died between the preview and this request. The reason stays on
      // screen in the dialog, and the dialog stops offering to add anything:
      // there is nothing left to add, and a toast that vanishes left the offer
      // standing.
      view.dead = true;
      $('#folder-add-list').replaceChildren();
      status.textContent = t(folderLinkGone);
      status.setAttribute('data-error', '');
      folderAddSync();
      return;
    }
    status.textContent = t(reason || 'Could not add this folder. Try again.');
    status.setAttribute('data-error', '');
    folderAddSync();
  }
}

async function openTelegramLinkPeer(result) {
  if (result.peer_details?.key === result.peer) {
    if (isDeletedPeer(result.peer_details)) showDeletedPeer(result.peer);
    rememberPeer(result.peer_details);
  }
  const post = Number.isSafeInteger(result.post) && result.post > 0 ? result.post : 0;
  return openPeer(result.peer, post, {
    verifyAccess: result.verify_link_access === true, botAttempt: result.bot_attempt, canJoin: result.can_join === true,
    joinRequest: result.join_request === true,
    joinPending: result.join_pending === true,
    joinUnconfirmed: result.join_unconfirmed === true,
  });
}

async function openLink(raw, origin = document.activeElement) {
  const url = String(raw || '').trim();
  if (!url) return;
  closeChatInvite();
  closeFolderAdd();
  const attempt = ++linkNavigation;
  const sourceLoad = state.chatLoad;
  const sourceAccount = signedInAccount();
  const sourceScope = chatMenuScope();
  if (!sourceAccount || accountView.changing) return;
  const sameAccount = () => !accountView.changing && signedInAccount() === sourceAccount && chatMenuScope() === sourceScope;
  const current = () => attempt === linkNavigation && sourceLoad === state.chatLoad && sameAccount();
  const route = (confirmed = false, invitePreview) => withTimeout(api('/api/open-link', {
    method: 'POST', body: JSON.stringify({ url, confirmed, invite_preview: invitePreview }),
  }), 35000, 'Telegram did not answer about that link.');

  let result;
  try {
    result = await route();
    if (!current()) return;
    if (result?.kind === 'confirm') {
      if (result.action === 'join_chat') {
        showChatInvite(result.invite_preview, route, current, origin);
        return;
      }
      if (result.action === 'add_folder') {
        showFolderAdd(result.folder, (slug, peers) => withTimeout(api('/api/folder/add', {
          method: 'POST', body: JSON.stringify({ slug, peers }),
        }), 35000, 'Telegram did not answer about that folder.'), current, origin);
        return;
      }
      const question = Object.hasOwn(linkConfirmations, result.action) && linkConfirmations[result.action];
      if (!question || !confirm(t(question))) return;
      result = await route(true);
      if (!current()) return;
    }
  } catch (err) {
    if (current()) toast(t(err.message || 'That link could not be opened.'), true);
    return;
  }
  if (result?.kind === 'unsupported') {
    toast(t(result.message || 'Uno does not handle this type of Telegram link yet.'), true);
    return;
  }
  if (result?.kind === 'telegram') {
    if (result.peer) await openTelegramLinkPeer(result);
    else if (result.action) await refreshDialogs();
    return;
  }
  if (result?.kind === 'external') openExternal(url);
}

// openViewer shows one photo at full size. The list loads thumbnails, so a
// photo has to be openable to be worth anything.

// The series view: what a channel's captions add up to, and the downloads that
// come from it. Everything here is a read of /api/vault plus two actions, so a
// channel nobody has scanned shows an empty state rather than a spinner.
const vaultState = { peer: '', data: null, request: 0 };
let vaultIndexView = null;
let vaultIndexScan = null;
// A scan that hit its own deadline with a durable checkpoint. Held here rather
// than in the view because the subtitle is repainted by every refresh, and a
// pause has to survive those repaints until the reader resumes or moves on.
let vaultPaused = null;

function vaultIndexCurrent(view) {
  return !!view?.peer && view === vaultIndexView && !$('#vault').hidden && !accountView.changing &&
    view.peer === vaultState.peer && view.scope === chatMenuScope() && view.owner === signedInAccount();
}

function vaultIndexMatchesScan(view, scan) {
  return !!view && !!scan && view.peer === scan.peer && view.scope === scan.scope && view.owner === scan.owner;
}

// The scan response is authoritative about a saved pause even if reading the
// catalogue is slow or fails. Paint only within that account/peer scope.
function paintVaultPause(refreshFailed = false) {
  if (!vaultIndexCurrent(vaultIndexView) || !vaultIndexMatchesScan(vaultIndexView, vaultPaused)) return false;
  $('#vault-sub').textContent = t('Scan paused. Progress saved.') +
    (refreshFailed ? ' ' + t('Uno could not read the Vault index.') : '');
  const button = $('#vault-scan');
  if (button) button.textContent = t('Resume scan');
  return true;
}

function renderVaultIndex() {
  const view = vaultIndexView;
  const expanded = vaultIndexCurrent(view) && view.expanded;
  $('#vault-index-toggle').setAttribute('aria-expanded', String(expanded));
  $('#vault-index-panel').hidden = !expanded;
  const summary = expanded && view.data;
  $('#vault-index-status').textContent = !expanded ? '' :
    vaultIndexMatchesScan(view, vaultIndexScan) ? t('Waiting for the channel scan to finish…') :
    view.pending ? t('Reading the Vault index…') :
    view.failed ? t('Uno could not read the Vault index.') :
    summary && !summary.scan_completed && !summary.indexed_posts ? t('No scan has finished for this channel yet.') :
    summary && !summary.scan_completed ? t('Showing indexed posts before a scan has finished.') :
    summary && !summary.indexed_posts ? t('No posts are indexed here.') : '';
  $('#vault-index-retry').hidden = !expanded || !view.failed;
  // An unscanned empty result is not evidence of an empty scanned index.
  const data = summary && (summary.scan_completed || summary.indexed_posts > 0) && summary;
  $('#vault-index-totals').hidden = !data;
  const number = data && new Intl.NumberFormat(dateLocale());
  $('#vault-index-posts').textContent = data ? number.format(data.indexed_posts) : '';
  $('#vault-index-variants').textContent = data ? number.format(data.indexed_variants) : '';
  $('#vault-index-unknown').textContent = data ? number.format(data.unknown_size_variants) : '';
  $('#vault-index-bytes').textContent = data ? vaultIndexSize(data.known_bytes) : '';
}

function vaultIndexSize(n) {
  // Same powers of 1024 as the Vault's file rows, with localized digits/units.
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return new Intl.NumberFormat(dateLocale(), {
    style: 'unit', unit: units[i], maximumFractionDigits: n < 10 && i > 0 ? 1 : 0,
  }).format(n);
}

async function requestVaultIndex(view) {
  if (!vaultIndexCurrent(view) || !view.expanded || view.pending || view.data ||
      vaultIndexMatchesScan(view, vaultIndexScan)) return;
  const receipt = {};
  view.pending = receipt;
  view.failed = false;
  renderVaultIndex();
  const current = () => vaultIndexCurrent(view) && view.pending === receipt;
  try {
    const data = await api(`/api/vault/stats?peer=${encodeURIComponent(view.peer)}`);
    if (!current() || !view.expanded) return;
    if (!data || typeof data.scan_completed !== 'boolean' ||
        !['indexed_posts', 'indexed_variants', 'known_bytes', 'unknown_size_variants']
        .every(key => Number.isInteger(data[key]) && data[key] >= 0)) throw new Error();
    view.data = data;
  } catch (_) {
    if (current() && view.expanded) view.failed = true;
  } finally {
    if (current()) {
      view.pending = null;
      if (view.expanded) renderVaultIndex();
    }
  }
}

function toggleVaultIndex() {
  const view = vaultIndexView;
  if (!vaultIndexCurrent(view)) return;
  view.expanded = !view.expanded;
  // A quick re-open shares the same pending read. A reply to a panel that
  // stays collapsed is discarded instead of updating hidden content.
  renderVaultIndex();
  if (view.expanded) void requestVaultIndex(view);
}

async function openVault(peer) {
  const box = $('#vault');
  if (!box) return;
  closeVaultMenu(false);
  vaultState.peer = peer || state.active || '';
  vaultIndexView = {
    peer: vaultState.peer, scope: chatMenuScope(), owner: signedInAccount(),
    expanded: false, data: null, pending: null, failed: false,
  };
  vaultPaused = null;
  box.hidden = false;
  const scanButton = $('#vault-scan');
  if (scanButton) scanButton.textContent = t('Scan channel');
  renderVaultIndex();
  $('#vault-title').textContent = t('Vault Studio');
  $('#vault-sub').textContent = t('Loading the Vault index…');
  $('#vault-body').innerHTML = '';
  $('#vault-downloads').innerHTML = '';
  await refreshVault();
}

function closeVault() {
  closeVaultMenu(false);
  const box = $('#vault');
  if (box) box.hidden = true;
  vaultIndexView = null;
  renderVaultIndex();
  ++vaultState.request;
}

async function refreshVault(scannedPosts) {
  const view = vaultIndexView;
  if (!vaultIndexCurrent(view)) return;
  const request = ++vaultState.request;
  const current = () => request === vaultState.request && vaultIndexCurrent(view);
  try {
    const data = await api(`/api/vault?peer=${encodeURIComponent(view.peer)}`);
    if (!current()) return;
    vaultState.data = data;
    renderVault(data, scannedPosts);
  } catch (_) {
    if (current() && !paintVaultPause(true)) $('#vault-sub').textContent = t('Uno could not read the Vault index.');
    return;
  }
  await refreshDownloads();
}

// Clean up only an explicit ATV label followed by an exact repeated prefix.
// The source title still identifies the series, the matching dialog and the
// queued file. Never delete repeated words within a title or split a series.
function vaultDisplayTitle(text) {
  const title = String(text || '');
  const match = /^(.+?)\s+ATV\s+(.+?)(\s+S\d{1,2}(?:E\d{1,4})?)?$/u.exec(title);
  if (!match) return title;
  const prefix = match[1].trim().split(/\s+/u).map(word => word.normalize().toLowerCase());
  const repeat = match[2].trim().split(/\s+/u).map(word => word.normalize().toLowerCase());
  if (repeat.length < 2 || prefix.length < repeat.length ||
      !repeat.every((word, index) => prefix[index] === word)) return title;
  return match[1].trim() + (match[3] || '');
}

function vaultEpisodeGroups(episodes) {
  const groups = new Map();
  for (const ep of episodes || []) {
    const key = (ep.episode || 0) + ':' + (ep.episode_end || 0);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ep);
  }
  return groups.values();
}

// Normalize only the source labels recognized by the catalog parser.
const vaultSources = new Map([
  ['BLURAY', 'Blu-ray'], ['BRRIP', 'BRRip'], ['BDRIP', 'BDRip'],
  ['WEBDL', 'WEB-DL'], ['WEBRIP', 'WEBRip'], ['HDTV', 'HDTV'],
  ['DVDRIP', 'DVDRip'], ['DVDSCR', 'DVDScr'], ['REMUX', 'REMUX'],
]);

function vaultVariantMetadata(variant) {
  const key = typeof variant.source === 'string' ? variant.source.toUpperCase().replace(/[\s._-]+/g, '') : '';
  return { source: vaultSources.get(key) || '', hdr: variant.hdr === true };
}

/* ---------- a whole season at one quality ---------- */

// The qualities this season actually has, so the picker offers what can be
// queued rather than a fixed list that may not exist here.
function vaultSeasonQualities(season) {
  const seen = [];
  for (const group of vaultEpisodeGroups(season.episodes)) {
    for (const v of group) {
      const q = v.quality || '';
      if (q && !seen.includes(q)) seen.push(q);
    }
  }
  return seen;
}

// The row a person uses to take the whole season: pick the quality, see what it
// costs and what is not there, then commit. Nothing is queued until the second
// press.
function vaultSeasonBulkRow(series, season) {
  // A film is one file: it has no episode numbers, so there is nothing to take
  // a season of, and the row it already has is the whole action. Offering the
  // button here would be a control that exists to fail.
  const episodes = (season.episodes || []).filter((v) => Number(v.episode) > 0);
  if (!episodes.length) return '';
  const qualities = vaultSeasonQualities(season);
  if (!qualities.length) return '';
  const options = qualities.map((q) => `<option value="${esc(q)}">${esc(q)}</option>`).join('');
  return `<div class="vault-season-actions">
    <label class="vault-season-quality"><span>${esc(t('Quality'))}</span>
      <select class="vault-bulk-quality" data-series="${esc(series.key)}" data-season-n="${Number(season.season)}">${options}</select>
    </label>
    <button type="button" class="ghost vault-bulk" data-series="${esc(series.key)}" data-season-n="${Number(season.season)}">${esc(t('Download season'))}</button>
  </div>
  <div class="vault-bulk-panel" hidden></div>`;
}

function vaultBulkPanel(button) {
  return button.closest('.vault-season')?.querySelector('.vault-bulk-panel') || null;
}

function vaultBulkQuality(button) {
  return button.closest('.vault-season')?.querySelector('.vault-bulk-quality')?.value || '';
}

async function vaultBulkPreview(button) {
  const panel = vaultBulkPanel(button);
  if (!panel || !vaultState.peer) return;
  const season = Number(button.dataset.seasonN || 0);
  const quality = vaultBulkQuality(button);
  panel.hidden = false;
  panel.setAttribute('aria-busy', 'true');
  panel.textContent = t('Reading the season…');
  try {
    const query = `peer=${encodeURIComponent(vaultState.peer)}&series=${encodeURIComponent(button.dataset.series || '')}` +
      `&season=${season}&quality=${encodeURIComponent(quality)}`;
    const data = await api(`/api/vault/bulk?${query}`);
    const episodes = Array.isArray(data.episodes) ? data.episodes : [];
    const saved = episodes.filter((e) => e.saved).length;
    const unavailable = episodes.filter((e) => e.unavailable).length;
    const missing = (data.missing || []).map((n) => 'E' + Number(n)).join(', ');
    const facts = [
      `${Number(data.to_queue || 0)} ${t('to download')}`,
      Number(data.bytes || 0) > 0 ? bytes(Number(data.bytes)) : '',
      saved ? `${saved} ${t('already saved')}` : '',
      unavailable ? `${unavailable} ${t('not available')}` : '',
      missing ? `${t('Missing')}: ${missing}` : '',
    ].filter(Boolean);
    panel.replaceChildren();
    const line = document.createElement('p');
    line.className = 'vault-bulk-facts';
    line.textContent = facts.join(' · ');
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'ghost vault-bulk-confirm';
    confirm.textContent = t('Queue them');
    confirm.dataset.series = button.dataset.series || '';
    confirm.dataset.seasonN = String(season);
    // The quality the total belongs to travels with the button, so the queue can
    // never use a different one from the one that was priced.
    confirm.dataset.quality = quality;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ghost vault-bulk-cancel';
    cancel.textContent = t('Cancel');
    const actions = document.createElement('div');
    actions.className = 'vault-bulk-actions';
    actions.append(confirm, cancel);
    panel.append(line, actions);
    panel.setAttribute('aria-busy', 'false');
  } catch (err) {
    panel.textContent = err.message || t('Uno could not read this season.');
    panel.setAttribute('aria-busy', 'false');
  }
}

async function vaultBulkQueue(button, quality) {
  const panel = vaultBulkPanel(button);
  if (!panel || !vaultState.peer) return;
  panel.setAttribute('aria-busy', 'true');
  try {
    const data = await api('/api/vault/bulk', { method: 'POST', body: JSON.stringify({
      peer: vaultState.peer, series: button.dataset.series || '',
      season: Number(button.dataset.seasonN || 0), quality,
    }) });
    const failed = Array.isArray(data.failed) ? data.failed : [];
    // Say what happened, not what was planned: nine of twelve is nine, and the
    // three that did not go in are counted rather than swallowed.
    panel.textContent = `${Number(data.queued || 0)} ${t('queued')}` +
      (Number(data.bytes || 0) > 0 ? ` · ${bytes(Number(data.bytes))}` : '') +
      (failed.length ? ` · ${failed.length} ${t('could not be queued')}` : '');
    panel.setAttribute('aria-busy', 'false');
    // The queue list is redrawn from the same message, not by reloading the
    // whole vault: reloading would wipe the answer the person just asked for.
    void refreshDownloads();
  } catch (err) {
    panel.textContent = err.message || t('Uno could not queue this season.');
    panel.setAttribute('aria-busy', 'false');
  }
}

function vaultSubtitle(scan, seriesCount, scannedPosts) {
  const count = new Intl.NumberFormat(dateLocale());
  const watermark = scan.watermark_id;
  let summary = t('Nothing indexed here yet. Select Scan channel.');
  if (scan.complete) {
    // A message ID is an identifier, not a grouped quantity.
    summary = (Number.isSafeInteger(watermark) && watermark > 0
      ? t('Index saved through message {id}. Indexed series: {count}.')
        .replace('{id}', new Intl.NumberFormat(dateLocale(), { useGrouping: false }).format(watermark))
      : t('Last scan finished. Indexed series: {count}.'))
      .replace('{count}', count.format(seriesCount));
  } else if (seriesCount > 0) {
    summary = t('Indexed series so far: {count}. Select Scan channel to continue.')
      .replace('{count}', count.format(seriesCount));
  }
  if (Number.isSafeInteger(scannedPosts) && scannedPosts >= 0) {
    return t('Posts indexed in this scan: {count}.').replace('{count}', count.format(scannedPosts)) + ' ' + summary;
  }
  return summary;
}

function renderVault(data, scannedPosts) {
  closeVaultMenu(false);
  const body = $('#vault-body');
  const series = (data && data.series) || [];
  const scan = (data && data.scan) || {};
  // A pause is not an error and not a finished scan: say it paused, keep the
  // rows that were saved, and leave Resume as the only way on. No retry is
  // started from here and no request goes to Telegram for it.
  if (!paintVaultPause()) {
    $('#vault-sub').textContent = vaultSubtitle(scan, series.length, scannedPosts);
    const scanButton = $('#vault-scan');
    if (scanButton) scanButton.textContent = t('Scan channel');
  }
  if (!series.length) {
    body.innerHTML = `<p class="vault-empty">${esc(t('No series in this index yet.'))}</p>`;
    return;
  }
  body.innerHTML = series.map((s) => {
    const originalTitle = s.title || s.key;
    const displayTitle = vaultDisplayTitle(originalTitle);
    return `
    <section class="vault-series" data-key="${esc(s.key)}">
      <div class="vault-series-head">
        <h4><bdi dir="auto" class="vault-series-title">${esc(displayTitle)}</bdi>${s.year ? ` <bdi class="vault-year">${Number(s.year)}</bdi>` : ''}</h4>
        <button type="button" class="ghost vault-tmdb-open">${s.match?.confirmed ? esc(t('Change TMDB match')) : esc(t('Find on TMDB'))}</button>
      </div>
      ${displayTitle === originalTitle ? '' : `<details class="vault-original"><summary>${esc(t('Original title'))}</summary><bdi dir="auto">${esc(originalTitle)}</bdi></details>`}
      ${s.match?.confirmed && s.match.title ? `<p class="vault-match">Matched: ${esc(s.match.title)}${s.match.year ? ' (' + Number(s.match.year) + ')' : ''}</p>` : ''}
      ${(s.seasons || []).map((season) => `
        <div class="vault-season" data-season="${Number(season.season)}">
          <span class="vault-season-name">${season.season ? esc(t('Season')) + ' ' + Number(season.season) : esc(t('Film'))}</span>
          ${vaultSeasonBulkRow(s, season)}
          <div class="vault-eps">
            ${Array.from(vaultEpisodeGroups(season.episodes), (variants) => {
              const e = variants[0];
              const episode = e.episode ? `E${Number(e.episode)}${e.episode_end > e.episode ? '–' + Number(e.episode_end) : ''}` : esc(t('Film'));
              return `<div class="vault-episode-group" role="group" aria-label="${esc(t('Episode'))} ${episode}">
                <bdi class="vault-episode-number">${episode}</bdi>
                <div class="vault-variants">${variants.map((v) => {
                  const size = Number(v.size) > 0 ? bytes(Number(v.size)) : '';
                  const { source, hdr } = vaultVariantMetadata(v);
                  const facts = [v.quality || t('Original quality'), source, hdr ? 'HDR' : '', size].filter(Boolean);
                  return `<button type="button" class="vault-ep" data-msg="${esc(v.msg_id)}" data-file="${esc(v.file_id || 0)}" data-size="${esc(v.size || 0)}"
                          data-quality="${esc(v.quality || '')}" data-title="${esc(originalTitle)}"
                          data-season-n="${Number(season.season)}" data-ep="${Number(v.episode)}" aria-label="${esc(t('Download episode'))}: ${episode}, ${esc(facts.join(', '))}">
                    <bdi class="vault-ep-quality">${esc(v.quality || t('Original quality'))}</bdi>
                    ${source ? `<bdi dir="ltr" class="vault-ep-source">${esc(source)}</bdi>` : ''}
                    ${hdr ? '<bdi dir="ltr" class="vault-ep-hdr">HDR</bdi>' : ''}
                    ${size ? `<bdi dir="ltr" class="vault-ep-size">${esc(size)}</bdi>` : ''}
                  </button>`;
                }).join('')}</div>
              </div>`;
            }).join('')}
            ${(season.missing || []).map((n) => `<span class="vault-missing">E${Number(n)} missing</span>`).join('')}
          </div>
        </div>`).join('')}
    </section>`;
  }).join('');
}

const tmdbSettings = { revision: 0, busy: false };

/* ---------- series episode context menu ---------- */

const vaultMenuItems = {
  download: ['Download episode', '<path d="M12 3v12m-4-4 4 4 4-4M5 17v3h14v-3"/>'],
  copy_name: ['Copy episode name', '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'],
};
let vaultMenuTarget = null;

function vaultEpisodeName(button) {
  const data = button.dataset;
  const title = data.title || '';
  const season = Number(data.seasonN || 0);
  const episode = Number(data.ep || 0);
  const suffix = (season ? ' S' + String(season).padStart(2, '0') : '') +
    (episode ? 'E' + String(episode).padStart(2, '0') : '');
  const quality = data.quality || '';
  return (title + suffix).trim() + (quality ? ' · ' + quality : '');
}

function vaultMenuModel(button) {
  if (!button || !button.isConnected || !$('#vault-body')?.contains(button) ||
      !button.classList.contains('vault-ep') || $('#vault').hidden || accountView.changing ||
      state.status?.state !== 'ready' || !vaultState.peer || !chatMenuScope()) return null;
  const actions = [];
  if (!button.disabled && !button.classList.contains('queued')) actions.push('download');
  actions.push('copy_name');
  return { actions, name: vaultEpisodeName(button) };
}

function vaultEpisodeButton(target) {
  const button = target?.button;
  if (!button || !button.isConnected || !$('#vault-body')?.contains(button)) return null;
  const data = button.dataset;
  if (data.msg !== target.msg || data.title !== target.title || data.seasonN !== target.seasonN ||
      data.ep !== target.ep || data.quality !== target.quality) return null;
  return button;
}

function vaultMenuCurrent(target) {
  if (!target || !target.scope || target.scope !== chatMenuScope() ||
      target.account !== signedInAccount() || accountView.changing || state.status?.state !== 'ready' ||
      !target.peer || target.peer !== vaultState.peer || target.request !== vaultState.request ||
      $('#vault').hidden) return false;
  return Boolean(vaultEpisodeButton(target));
}

function closeVaultMenu(restore = false) {
  const target = vaultMenuTarget;
  if (!target) return;
  vaultMenuTarget = null;
  const menu = $('#vault-menu');
  menu.hidden = true;
  $('#vault-menu-actions').replaceChildren();
  if (restore && vaultMenuCurrent(target)) {
    const button = vaultEpisodeButton(target);
    if (button?.getClientRects().length) button.focus({ preventScroll: true });
  }
}

function showVaultMenu(button, point) {
  const model = vaultMenuModel(button);
  if (!model) return false;
  closeVaultMenu(false);
  const menu = $('#vault-menu');
  const data = button.dataset;
  vaultMenuTarget = {
    button, peer: vaultState.peer, request: vaultState.request, scope: chatMenuScope(),
    account: signedInAccount(), msg: data.msg || '', title: data.title || '',
    seasonN: data.seasonN || '', ep: data.ep || '', quality: data.quality || '',
    name: model.name, actions: model.actions,
  };
  $('#vault-menu-title').textContent = model.name;
  $('#vault-menu-actions').innerHTML = model.actions.map(action => {
    const [label, icon] = vaultMenuItems[action];
    return menuItemMarkup('data-vault-action', action, t(label), icon);
  }).join('');
  menu.setAttribute('aria-label', `${t('Episode actions')}: ${model.name}`);
  menu.hidden = false;
  placePopupMenu(menu, point, button.getBoundingClientRect());
  focusMenuFirst(menu);
  return true;
}

function bindVaultMenu() {
  const body = $('#vault-body');
  const menu = $('#vault-menu');
  if (!body || !menu) return;
  body.addEventListener('contextmenu', event => {
    if (!event.isTrusted || window.getSelection()?.isCollapsed === false) return;
    const button = event.target.closest('.vault-ep');
    if (!button || !body.contains(button)) return;
    if (showVaultMenu(button, { x: event.clientX, y: event.clientY })) event.preventDefault();
  });
  body.addEventListener('keydown', event => {
    if (!event.isTrusted || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
    if (window.getSelection()?.isCollapsed === false) return;
    const button = event.target.closest('.vault-ep');
    if (button && showVaultMenu(button, null)) event.preventDefault();
  });
  menu.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const item = event.target.closest('[data-vault-action]');
    if (!item) return;
    const action = item.dataset.vaultAction;
    const target = vaultMenuTarget;
    const button = vaultMenuCurrent(target) ? vaultEpisodeButton(target) : null;
    const model = button ? vaultMenuModel(button) : null;
    const allowed = Boolean(model && target.actions.includes(action) && model.actions.includes(action));
    closeVaultMenu(true);
    if (!allowed || !button) return;
    if (action === 'download') {
      void queueVaultDownload(button);
      return;
    }
    if (action === 'copy_name') {
      if (!navigator.clipboard?.writeText) { toast(t('Could not copy'), true); return; }
      navigator.clipboard.writeText(target.name).then(() => {
        if (vaultMenuCurrent(target)) toast(t('Copied'));
      }, () => {
        if (vaultMenuCurrent(target)) toast(t('Could not copy'), true);
      });
    }
  });
  bindPopupMenuKeys(menu, restore => closeVaultMenu(restore));
  document.addEventListener('pointerdown', event => {
    if (vaultMenuTarget && !menu.contains(event.target)) closeVaultMenu(false);
  });
  document.addEventListener('contextmenu', event => {
    if (vaultMenuTarget && !menu.contains(event.target) && !event.target.closest('.vault-ep')) closeVaultMenu(false);
  });
  window.addEventListener('resize', () => closeVaultMenu(true));
}

async function loadTMDBSettings() {
  const request = ++tmdbSettings.revision;
  const status = $('#tmdb-settings-status');
  const remove = $('#tmdb-remove');
  status.textContent = '';
  remove.disabled = true;
  try {
    const data = await api('/api/vault/tmdb');
    if (request !== tmdbSettings.revision) return;
    remove.disabled = !data.configured;
    status.textContent = data.configured ? t('A credential is saved on this device.') : t('No credential saved. The Vault still works without it.');
  } catch (err) {
    if (request !== tmdbSettings.revision) return;
    status.textContent = err.message || t('Could not read the TMDB setting.');
    remove.disabled = false;
  }
}

async function changeTMDBSettings(remove) {
  if (tmdbSettings.busy) return;
  const input = $('#tmdb-credential');
  const status = $('#tmdb-settings-status');
  const value = input.value.trim();
  if (!remove && !value) {
    status.textContent = t('Enter a TMDB API key or Read Access Token.');
    input.focus();
    return;
  }
  ++tmdbSettings.revision;
  tmdbSettings.busy = true;
  input.value = '';
  $('#tmdb-save').disabled = true;
  $('#tmdb-remove').disabled = true;
  try {
    await api('/api/vault/tmdb', remove ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify({ credential: value }) });
    await loadTMDBSettings();
  } catch (err) {
    status.textContent = err.message || t('Could not update the TMDB setting.');
    $('#tmdb-remove').disabled = false;
  } finally {
    $('#tmdb-save').disabled = false;
    tmdbSettings.busy = false;
  }
}

function showTMDBLookup(button) {
  const card = button.closest('.vault-series');
  if (card.querySelector('.vault-tmdb-form')) return;
  const series = vaultState.data?.series?.find(s => s.key === card.dataset.key);
  if (!series) return;
  const form = document.createElement('form');
  form.className = 'vault-tmdb-form';
  form.innerHTML = `<div class="tmdb-actions">
    <input required maxlength="150" aria-label="${esc(t('TMDB title'))}">
    <select aria-label="${esc(t('Media type'))}"><option value="tv">${esc(t('TV series'))}</option><option value="movie">${esc(t('Film'))}</option></select>
    <button class="ghost tmdb-submit" type="submit">${esc(t('Search TMDB'))}</button>
    <button class="ghost tmdb-cancel" type="button">${esc(t('Cancel'))}</button>
  </div>
  <p class="tmdb-lookup-status" role="status">${esc(t('Search sends this title to TMDB.'))}</p>
  <div class="tmdb-matches"></div>`;
  const field = form.querySelector('input');
  const kind = form.querySelector('select');
  const submit = form.querySelector('.tmdb-submit');
  const status = form.querySelector('.tmdb-lookup-status');
  const choices = form.querySelector('.tmdb-matches');
  field.value = series.title || series.key;
  kind.value = (series.seasons || []).some(season => season.season > 0) ? 'tv' : 'movie';
  button.after(form);
  button.hidden = true;
  field.focus();
  form.querySelector('.tmdb-cancel').onclick = () => {
    form.remove();
    button.hidden = false;
    button.focus();
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    choices.replaceChildren();
    status.textContent = t('Looking up titles…');
    const current = () => form.isConnected && !$('#vault').hidden;
    try {
      const query = field.value.trim();
      const data = await api('/api/vault/tmdb/search', { method: 'POST', body: JSON.stringify({
        query, kind: kind.value, language: document.documentElement.lang,
      }) });
      if (!current()) return;
      const matches = data.results || [];
      status.textContent = matches.length ? t('Choose the match to save it to the Vault.') : t('No matches. Try a different title or media type.');
      for (const match of matches) {
        const row = document.createElement('div');
        const pick = document.createElement('button');
        const original = match.original_title && match.original_title !== match.title ? ' / ' + match.original_title : '';
        pick.type = 'button';
        pick.className = 'ghost';
        pick.textContent = match.title + original + (match.year ? ' (' + match.year + ')' : '');
        row.append(pick);
        if (match.overview) {
          const note = document.createElement('p');
          note.textContent = match.overview;
          row.append(note);
        }
        pick.addEventListener('click', async () => {
          if (submit.disabled || !current()) return;
          const buttons = choices.querySelectorAll('button');
          for (const option of buttons) option.disabled = true;
          submit.disabled = true;
          try {
            await api('/api/vault/match', { method: 'POST', body: JSON.stringify({
              series_key: series.key, tmdb_id: match.id, title: match.title, year: match.year || 0,
            }) });
            if (current()) {
              await refreshVault();
              const updated = [...document.querySelectorAll('.vault-series')].find(el => el.dataset.key === series.key);
              updated?.querySelector('.vault-tmdb-open')?.focus();
            }
          } catch (err) {
            if (current()) status.textContent = err.message || t('Could not save this match.');
          } finally {
            for (const option of buttons) option.disabled = false;
            submit.disabled = false;
          }
        });
        choices.append(row);
      }
    } catch (err) {
      if (current()) status.textContent = err.message || t('Could not search TMDB.');
    } finally { submit.disabled = false; }
  });
}

async function queueVaultDownload(btn) {
  const peer = vaultState.peer;
  if (!peer) return;
  const quality = btn.dataset.quality || '';
  const title = btn.dataset.title || 'episode';
  const season = Number(btn.dataset.seasonN || 0);
  const ep = Number(btn.dataset.ep || 0);
  const name = `${title}${season ? ' S' + String(season).padStart(2, '0') : ''}${ep ? 'E' + String(ep).padStart(2, '0') : ''}`;
  btn.disabled = true;
  try {
    await api('/api/vault/download', {
      method: 'POST',
      body: JSON.stringify({
        peer, msg_id: Number(btn.dataset.msg), variant: quality,
        size: Number(btn.dataset.size || 0), file_id: Number(btn.dataset.file || 0), name,
      }),
    });
    btn.classList.add('queued');
    await refreshDownloads();
  } catch (err) {
    btn.disabled = false;
    btn.title = err.message || t('That download could not be queued.');
  }
}

// Downloads are a durable queue in the core. The panel draws a real progress
// bar from the queue snapshot and updates it live from the core's "download"
// events, so a 2 GB file does not look stuck at "queued" until it is done.
let downloadsRequest = 0;

function clampProgress(done, total) {
  const t = Number(total || 0);
  const d = Number(done || 0);
  if (!Number.isFinite(t) || t <= 0) return { done: 0, total: 0, pct: 0 };
  const safeDone = Number.isFinite(d) ? Math.max(0, Math.min(d, t)) : 0;
  return { done: safeDone, total: t, pct: Math.floor((safeDone / t) * 100) };
}

const downloadStates = ['queued', 'running', 'paused', 'done', 'failed', 'canceled'];

function downloadRowHTML(d) {
  return `<div class="download-row" data-id="${esc(d.id)}" role="group">
    <div class="download-head">
      <span class="download-name" dir="auto"><bdi class="download-title"></bdi> <bdi class="download-quality"></bdi></span>
      <span class="download-state" role="status"><span class="download-status"></span> <span class="download-reason" dir="auto" hidden></span></span>
    </div>
    <div class="download-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><span class="download-fill"></span></div>
    <div class="download-facts"><bdi dir="ltr"></bdi></div>
    <div class="download-actions">
      <button type="button" class="ghost-btn" data-act="pause">${esc(t('Pause'))}</button>
      <button type="button" class="ghost-btn" data-act="resume">${esc(t('Resume'))}</button>
      <button type="button" class="ghost-btn" data-act="remove">${esc(t('Remove'))}</button>
    </div>
  </div>`;
}

function setDownloadRowState(row, status, progressBytes, reason) {
  const statusKey = downloadStates.includes(status) ? status : 'queued';
  const progress = $('[role="progressbar"]', row);
  let pct = Number(progress.getAttribute('aria-valuenow') || 0);
  row.dataset.state = statusKey;
  if (progressBytes) {
    const { done, total, pct: ratio } = clampProgress(progressBytes.done, progressBytes.total);
    pct = ratio;
    const count = total > 0 ? `${bytes(done) || '0 B'} / ${bytes(total)}` : '';
    $('.download-facts bdi', row).textContent = count;
    if (count) progress.setAttribute('aria-valuetext', count);
    else progress.removeAttribute('aria-valuetext');
  }
  if (statusKey === 'done') pct = 100;
  progress.setAttribute('aria-valuenow', String(pct));
  $('.download-fill', row).style.setProperty('--download-pct', pct + '%');
  $('.download-status', row).textContent = statusKey === 'running' ? `${t(statusKey)} · ${pct}%` : t(statusKey);
  const failure = $('.download-reason', row);
  if (statusKey !== 'failed' || typeof reason === 'string') {
    failure.textContent = statusKey === 'failed' ? reason : '';
    failure.hidden = !failure.textContent;
  }
  $('[data-act="pause"]', row).hidden = !['queued', 'running', 'failed'].includes(statusKey);
  $('[data-act="resume"]', row).hidden = statusKey !== 'paused';
  $('[data-act="remove"]', row).disabled = statusKey === 'running';
}

function setDownloadRow(row, d) {
  const original = String(d.file_name || d.media_id || '');
  const display = vaultDisplayTitle(original);
  const quality = d.variant || '';
  $('.download-title', row).textContent = display;
  $('.download-name', row).title = original;
  const qualityEl = $('.download-quality', row);
  qualityEl.textContent = quality;
  qualityEl.hidden = !quality;
  const label = original + (quality ? ' · ' + quality : '');
  row.setAttribute('aria-label', `${t('Downloads')}: ${label}`);
  $('[role="progressbar"]', row).setAttribute('aria-label', label);
  for (const [action, message] of [['pause', 'Pause'], ['resume', 'Resume'], ['remove', 'Remove']]) {
    $('[data-act="' + action + '"]', row).setAttribute('aria-label', `${t(message)}: ${original}`);
  }
  setDownloadRowState(row, d.state, { done: d.offset, total: d.size }, d.last_error || '');
}

function renderDownloads(rows) {
  const box = $('#vault-downloads');
  if (!box) return;
  if (!rows.length) {
    box.innerHTML = `<p class="vault-empty">${esc(t('Nothing queued.'))}</p>`;
    return;
  }
  // Keep each queue row and button alive during snapshots as well as events.
  // Setting focus again is needed only if the server changes the row order.
  const focused = document.activeElement?.closest('#vault-downloads [data-act]');
  const existing = new Map($$('.download-row', box).map(row => [row.dataset.id, row]));
  $('.vault-empty', box)?.remove();
  let next = box.firstElementChild;
  for (const d of rows) {
    const id = String(d.id);
    let row = existing.get(id);
    if (!row) {
      const template = document.createElement('template');
      template.innerHTML = downloadRowHTML(d);
      row = template.content.firstElementChild;
    } else {
      existing.delete(id);
    }
    setDownloadRow(row, d);
    if (row !== next) box.insertBefore(row, next);
    next = row.nextElementSibling;
  }
  for (const row of existing.values()) row.remove();
  if (focused?.isConnected && !focused.hidden && !focused.disabled && document.activeElement !== focused) {
    focused.focus({ preventScroll: true });
  }
}

function applyDownloadEvent(p) {
  if (!p || !p.id) return;
  const box = $('#vault-downloads');
  if (!box || $('#vault').hidden) return;
  const row = $$('.download-row', box).find(el => el.dataset.id === String(p.id));
  if (!row) { void refreshDownloads(); return; }
  const progress = typeof p.done === 'number' && typeof p.total === 'number'
    ? { done: p.done, total: p.total } : null;
  setDownloadRowState(row, p.state || row.dataset.state, progress, p.reason);
}

async function refreshDownloads() {
  const box = $('#vault-downloads');
  if (!box || $('#vault').hidden) return;
  const request = ++downloadsRequest;
  let data;
  try {
    data = await api('/api/downloads');
  } catch (err) {
    if (request !== downloadsRequest) return;
    box.innerHTML = `<p class="vault-empty">${esc(t('The download list could not be read.'))}: ${esc(err.message || '')}</p>`;
    return;
  }
  if (request !== downloadsRequest) return;
  renderDownloads((data && data.downloads) || []);
}

async function downloadAction(id, action) {
  if (action === 'remove' && !confirm(t('Remove this download from the list?'))) return;
  try {
    await api('/api/downloads/action', { method: 'POST', body: JSON.stringify({ id: Number(id), action }) });
  } catch (err) {
    toast(err?.message || t('The download action could not be confirmed.'), true);
  }
  await refreshDownloads();
}

let viewerTarget = null;

function viewerContextCurrent(target) {
  return target && !accountView.changing && state.status?.state === 'ready' &&
    target.scope === chatMenuScope() && target.load === state.chatLoad && target.peer === state.active;
}

function currentViewerMessage(target) {
  if (!viewerContextCurrent(target)) return null;
  return state.messages.find(m => m.msg_id === target.id && m.peer_key === target.peer &&
    m.media_kind === target.kind && m.media_json === target.media &&
    (target.kind !== 'photo' || String(m.photo_revision || '') === target.revision) &&
    !!m.ttl === target.ttl && !!m.deleted === target.deleted && m.noforwards === target.noforwards);
}

function viewerTargetFor(m) {
  return { id: m.msg_id, peer: m.peer_key, kind: m.media_kind, media: m.media_json,
    // Which picture this is, as the core stamped it. A photo the core could not
    // stamp has none, and is fetched the way it always was.
    revision: m.media_kind === 'photo' ? String(m.photo_revision || '') : '',
    scope: chatMenuScope(), load: state.chatLoad, ttl: !!m.ttl, deleted: !!m.deleted, noforwards: m.noforwards };
}

// Only a still image the full-size viewer can draw belongs in the run: a video
// sticker plays inline and a missing payload has nothing to show.
function viewerImage(m, info = mediaInfoOf(m)) {
  if (m.media_kind !== 'photo' && m.media_kind !== 'sticker') return false;
  const mime = String(info.mime || '').split(';')[0].trim();
  return !info.missing && (!mime || /^image\/(?:jpeg|png|webp|gif|avif|bmp)$/i.test(mime));
}

// The run a person steps through: the pictures of this chat, in the order the
// chat holds them. A one-time, removed or no-forwards item is left out because
// it needs its own opener, not because it is not a picture.
function viewerCanNavigate(m) {
  if (!m || m.ttl || m.deleted || m.noforwards === 'protected' ||
      !Number.isSafeInteger(m.msg_id) || m.msg_id <= 0 || m.msg_id > 2147483647) return false;
  return viewerImage(m);
}

function viewerGallery(target) {
  const current = target && currentViewerMessage(target);
  if (!current || !viewerCanNavigate(current)) return [];
  return state.messages.filter(m => m.peer_key === target.peer && viewerCanNavigate(m));
}

function viewerGalleryIndex(target, gallery) {
  return target ? gallery.findIndex(m => m.msg_id === target.id && m.peer_key === target.peer) : -1;
}

function updateViewerNav() {
  const box = $('#viewer');
  const prev = $('#viewer-prev');
  const next = $('#viewer-next');
  const count = $('#viewer-count');
  if (!box || !prev || !next || !count) return;
  const target = viewerTarget;
  const gallery = viewerGallery(target);
  const index = viewerGalleryIndex(target, gallery);
  if (!box.open || index < 0 || gallery.length <= 1) {
    prev.hidden = next.hidden = count.hidden = true;
    prev.disabled = next.disabled = true;
    count.textContent = '';
    return;
  }
  const before = gallery[index - 1];
  const after = gallery[index + 1];
  prev.hidden = next.hidden = count.hidden = false;
  prev.disabled = !before;
  next.disabled = !after;
  prev.setAttribute('aria-label', t(before?.media_kind === 'sticker' ? 'Previous sticker' : 'Previous photo'));
  next.setAttribute('aria-label', t(after?.media_kind === 'sticker' ? 'Next sticker' : 'Next photo'));
  count.textContent = t(target.kind === 'photo' ? 'Photo {n} of {total}' : 'Sticker {n} of {total}')
    .replace('{n}', String(index + 1)).replace('{total}', String(gallery.length));
}

function paintViewerMessage(target, m) {
  const box = $('#viewer');
  box.setAttribute('aria-label', t(target.kind === 'photo' ? 'Photo viewer' : 'Sticker viewer'));
  $('#viewer-img').alt = t(target.kind === 'photo' ? 'Photo' : 'Sticker');
  $('#viewer-name').textContent = m.text || '';
  updateViewerNav();
}

// The open photo follows the chat: a caption edit repaints it, a replacement
// photo reloads it, and a message that is gone closes it.
function refreshOpenViewer() {
  if (!viewerTarget) return;
  const row = viewerContextCurrent(viewerTarget)
    ? state.messages.find(m => m.msg_id === viewerTarget.id && m.peer_key === viewerTarget.peer) : null;
  if (!row) { closeViewer(false); return; }
  if (!currentViewerMessage(viewerTarget)) {
    // The message is still here but its picture is not the one on screen: the
    // photo was replaced. Show the one it holds now, with the bytes that go with
    // it, rather than the old picture under a new caption.
    if (!viewerImage(row) || !viewerCanNavigate(row)) { closeViewer(false); return; }
    viewerTarget = viewerTargetFor(row);
    paintViewerMessage(viewerTarget, row);
    // A replaced picture is a new picture: it opens fitted, not through the
    // zoom the old one was being looked at with.
    resetViewerZoom();
    void loadViewerImage(viewerTarget);
    return;
  }
  if ($('#viewer-name').textContent !== (row.text || '')) {
    $('#viewer-name').textContent = row.text || '';
  }
  updateViewerNav();
}

function showViewerMessage(m) {
  const box = $('#viewer');
  if (!box.open) return false;
  const target = viewerTargetFor(m);
  if (!target.scope || !Number.isSafeInteger(target.id) || target.id <= 0 ||
      !viewerCanNavigate(m) || !currentViewerMessage(target)) return false;
  closeViewerMenu(false);
  viewerTarget = target;
  paintViewerMessage(target, m);
  resetViewerZoom();
  void loadViewerImage(target);
  return true;
}

// One step through the chat's pictures. The ends stop rather than wrap, so a
// held arrow key cannot spin through the chat.
function stepViewer(delta) {
  const target = viewerTarget;
  const gallery = viewerGallery(target);
  const index = viewerGalleryIndex(target, gallery);
  if (index < 0) return false;
  const next = gallery[index + delta];
  if (!next) return false;
  const focused = document.activeElement;
  const moved = showViewerMessage(next);
  if (moved && focused?.matches?.('#viewer-prev, #viewer-next') && focused.disabled) {
    const other = focused.id === 'viewer-prev' ? $('#viewer-next') : $('#viewer-prev');
    (other && !other.disabled ? other : $('#viewer-close')).focus({ preventScroll: true });
  }
  return moved;
}

function openViewer(m) {
  const box = $('#viewer');
  const target = viewerTargetFor(m);
  if (box.open || !target.scope || !Number.isSafeInteger(target.id) || target.id <= 0 ||
      !viewerImage(m) || !currentViewerMessage(target)) return;
  viewerTarget = target;
  paintViewerMessage(target, m);
  box.hidden = false;
  box.showModal();
  bindViewerZoom();
  resetViewerZoom();
  // showModal flips box.open, which updateViewerNav checks.
  updateViewerNav();
  void loadViewerImage(target);
}

// Only borrow a decoded thumbnail that was served for this exact account and
// photo revision. Old rows without a photo stamp still open directly at full size.
function viewerPhotoPreview(target) {
  if (target.kind !== 'photo' || !target.revision || target.ttl || target.deleted || target.noforwards === 'protected') return '';
  const node = $(`#messages .msg[data-id="${target.id}"] .shot[data-state="ready"] img[data-media]`);
  if (!node || node.hidden || !node.complete || !node.naturalWidth || node.dataset.photoScope !== target.scope ||
      node.dataset.media !== viewerMediaPath(target.peer, target.id, true, target.revision)) return '';
  return node.getAttribute('src') || '';
}

async function loadViewerImage(target, retry = false) {
  const box = $('#viewer');
  const img = $('#viewer-img');
  const feedback = $('#viewer-feedback');
  const status = $('#viewer-status');
  const retryButton = $('#viewer-retry');
  const row = currentViewerMessage(target);
  if (viewerTarget !== target || !row ||
      (retry && (box.dataset.state !== 'failed' || target.ttl || target.deleted))) return;
  const preview = retry ? (!img.hidden && img.getAttribute('src')) : viewerPhotoPreview(target);
  if (!retry) {
    if (preview) img.src = preview;
    else img.removeAttribute('src');
    img.hidden = !preview;
    // The first frame is the row's thumbnail, blown up to the stage: softened,
    // so the wait reads as that photo arriving rather than as a small one
    // stretched. The picture itself replaces it below, and the blur goes with it.
    if (preview) box.dataset.preview = 'thumb';
    else delete box.dataset.preview;
    const { w, h } = mediaInfoOf(row);
    target.fit = preview && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
    reclampViewerZoom();
  }
  box.dataset.state = 'loading';
  feedback.hidden = Boolean(preview) && !retry;
  status.textContent = t('Loading full image…');
  retryButton.hidden = !retry;
  retryButton.setAttribute('aria-disabled', 'true');
  const waiting = preview && !retry ? setTimeout(() => {
    if (viewerTarget === target && currentViewerMessage(target)) feedback.hidden = false;
  }, 350) : null;
  const path = viewerMediaPath(target.peer, target.id, false, target.revision);
  // A stamped image must never retry without its stamp. Refreshing the row is
  // what gives the viewer a new identity after Telegram replaces a photo.
  const src = await mediaSrc(path, retry, () => viewerTarget === target && currentViewerMessage(target), target.scope);
  clearTimeout(waiting);
  if (viewerTarget !== target) return;
  if (!currentViewerMessage(target)) { refreshOpenViewer(); return; }
  if (!src) {
    box.dataset.state = 'failed';
    delete box.dataset.preview;
    feedback.hidden = false;
    status.textContent = t('Full image unavailable');
    retryButton.hidden = target.ttl || target.deleted;
    retryButton.removeAttribute('aria-disabled');
    return;
  }
  img.src = src;
  img.hidden = false;
  box.dataset.state = 'ready';
  delete box.dataset.preview;
  reclampViewerZoom();
  if (document.activeElement === retryButton) $('#viewer-close').focus();
  status.textContent = '';
  feedback.hidden = true;
}

/* ---------- zoom in the photo viewer ---------- */

// A photo in the viewer can be looked at closer: double-click or the + and - keys
// step through the zoom levels, the wheel does the same, and a zoomed photo can be
// dragged. Everything resets when the viewer closes, so the next photo opens fitted.
const VIEWER_ZOOM_STEPS = [1, 1.5, 2, 3, 4];

function viewerZoomState() {
  if (!state.viewerZoom) state.viewerZoom = { scale: 1, x: 0, y: 0 };
  return state.viewerZoom;
}

function applyViewerZoom() {
  const img = $('#viewer-img');
  const badge = $('#viewer-zoom');
  if (!img) return;
  const zoom = viewerZoomState();
  img.style.transform = zoom.scale === 1 ? ''
    : `translate(${Math.round(zoom.x)}px, ${Math.round(zoom.y)}px) scale(${zoom.scale})`;
  img.classList.toggle('zoomed', zoom.scale > 1);
  if (badge) {
    badge.hidden = zoom.scale === 1;
    badge.textContent = `${Math.round(zoom.scale * 100)}%`;
  }
}

function resetViewerZoom() {
  state.viewerZoom = { scale: 1, x: 0, y: 0 };
  applyViewerZoom();
}

function stepViewerZoom(direction) {
  const zoom = viewerZoomState();
  const current = VIEWER_ZOOM_STEPS.findIndex((s) => Math.abs(s - zoom.scale) < 0.01);
  const at = current === -1 ? 0 : current;
  const next = Math.min(VIEWER_ZOOM_STEPS.length - 1, Math.max(0, at + direction));
  zoom.scale = VIEWER_ZOOM_STEPS[next];
  // Zooming back out re-centres: a pan that only made sense at 4x leaves the
  // photo somewhere odd at 1.5x.
  if (zoom.scale === 1) { zoom.x = 0; zoom.y = 0; }
  else clampViewerPan();
  applyViewerZoom();
}

// How far the photo can be panned on each axis: half of whatever the zoomed image
// sticks out past the stage. An axis where the image does not fill the stage has
// no room to pan at all, and stays centred rather than sliding into background.
function viewerPanLimits(scale = viewerZoomState().scale) {
  const stage = $('#viewer-stage');
  const img = $('#viewer-img');
  if (!stage || !img) return { x: 0, y: 0 };
  // offsetWidth is the layout box - the size the photo is drawn at before the
  // transform - so the rendered size is that box times the zoom.
  const renderedW = img.offsetWidth * scale;
  const renderedH = img.offsetHeight * scale;
  return {
    x: Math.max(0, (renderedW - stage.clientWidth) / 2),
    y: Math.max(0, (renderedH - stage.clientHeight) / 2),
  };
}

function clampViewerPan() {
  const zoom = viewerZoomState();
  const limits = viewerPanLimits();
  zoom.x = Math.max(-limits.x, Math.min(limits.x, zoom.x));
  zoom.y = Math.max(-limits.y, Math.min(limits.y, zoom.y));
  return limits;
}

// A resize, a different photo or a new zoom all change the room available, so the
// pan is put back inside it rather than left showing background.
function reclampViewerZoom() {
  if (!$('#viewer').open) return;
  const img = $('#viewer-img');
  const stage = $('#viewer-stage');
  const fit = viewerTarget?.fit;
  const scale = fit && Math.min(1, stage.clientWidth / fit.w, stage.clientHeight / fit.h);
  img.style.inlineSize = scale > 0 ? `${fit.w * scale}px` : '';
  img.style.blockSize = scale > 0 ? `${fit.h * scale}px` : '';
  clampViewerPan();
  applyViewerZoom();
}

function bindViewerZoom() {
  const stage = $('#viewer-stage');
  const img = $('#viewer-img');
  if (!stage || !img || stage.dataset.zoomBound) return;
  stage.dataset.zoomBound = '1';
  stage.addEventListener('dblclick', (event) => {
    if (event.target.closest('button')) return;
    const zoom = viewerZoomState();
    if (zoom.scale > 1) resetViewerZoom();
    else { zoom.scale = 2; applyViewerZoom(); }
  });
  stage.addEventListener('wheel', (event) => {
    if (!img || img.hidden) return;
    event.preventDefault();
    stepViewerZoom(event.deltaY < 0 ? 1 : -1);
  }, { passive: false });
  let drag = null;
  stage.addEventListener('pointerdown', (event) => {
    const zoom = viewerZoomState();
    if (zoom.scale === 1 || event.button !== 0 || !img || img.hidden) return;
    drag = { x: event.clientX, y: event.clientY, ox: zoom.x, oy: zoom.y, id: event.pointerId };
    img.classList.add('dragging');
    // A pointer that is already gone (or a synthetic one) has nothing to capture;
    // the drag still works without it because the stage keeps receiving moves.
    try { stage.setPointerCapture?.(event.pointerId); } catch (e) { /* no active pointer */ }
  });
  stage.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const zoom = viewerZoomState();
    zoom.x = drag.ox + (event.clientX - drag.x);
    zoom.y = drag.oy + (event.clientY - drag.y);
    clampViewerPan();
    applyViewerZoom();
  });
  const endDrag = (event) => {
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    drag = null;
    img.classList.remove('dragging');
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => reclampViewerZoom());
    observer.observe(stage);
  }
  window.addEventListener('resize', reclampViewerZoom);
  document.addEventListener('keydown', (event) => {
    if (!$('#viewer').open) return;
    if (event.key === '+' || event.key === '=') { event.preventDefault(); stepViewerZoom(1); }
    else if (event.key === '-' || event.key === '_') { event.preventDefault(); stepViewerZoom(-1); }
    else if (event.key === '0') { event.preventDefault(); resetViewerZoom(); }
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      // In a right-to-left page the buttons swap sides, so the keys follow them:
      // the left arrow then steps forward through the chat.
      const rtl = document.documentElement.dir === 'rtl';
      const forward = (event.key === 'ArrowRight') !== rtl;
      if (stepViewer(forward ? 1 : -1)) event.preventDefault();
    }
  });
}

/* ---------- photo and sticker viewer context menu ---------- */

const viewerMenuItems = {
  save: ['Save image', '<path d="M12 3v12m-4-4 4 4 4-4M5 17v3h14v-3"/>'],
  close: ['Close the photo', '<path d="m6 6 12 12M18 6 6 18"/>'],
};
let viewerMenuTarget = null;

function viewerMenuModel() {
  const box = $('#viewer');
  const target = viewerTarget;
  if (!box.open || !target || accountView.changing || !currentViewerMessage(target)) return null;
  const img = $('#viewer-img');
  const src = img.getAttribute('src') || '';
  // One-time and already-deleted media keep Telegram's protection.
  const save = box.dataset.state === 'ready' && !img.hidden && !target.ttl && !target.deleted &&
    /^data:image\/(?:jpeg|png|webp|gif|avif|bmp);base64,[a-z0-9+/=]+$/i.test(src);
  return { actions: save ? ['save', 'close'] : ['close'], kind: target.kind, src: save ? src : '' };
}

function viewerMenuCurrent(target) {
  if (!target || viewerTarget !== target.viewer || !$('#viewer').open || accountView.changing ||
      target.account !== signedInAccount() || !currentViewerMessage(target.viewer)) return false;
  return true;
}

function closeViewerMenu(restore = false) {
  const target = viewerMenuTarget;
  if (!target) return;
  viewerMenuTarget = null;
  const menu = $('#viewer-menu');
  menu.hidden = true;
  menu.replaceChildren();
  if (restore && viewerMenuCurrent(target)) {
    const box = $('#viewer');
    const trigger = target.trigger && box.contains(target.trigger) && target.trigger.getClientRects().length
      ? target.trigger : $('#viewer-close');
    (trigger || box).focus({ preventScroll: true });
  }
}

function showViewerMenu(point, trigger) {
  const model = viewerMenuModel();
  if (!model) return false;
  closeViewerMenu(false);
  const box = $('#viewer');
  const menu = $('#viewer-menu');
  const anchor = trigger && box.contains(trigger) && trigger.matches('button') ? trigger : $('#viewer-close');
  viewerMenuTarget = {
    viewer: viewerTarget, account: signedInAccount(), actions: model.actions,
    kind: model.kind, src: model.src, trigger: anchor,
  };
  menu.innerHTML = model.actions.map(action => {
    const [label, icon] = action === 'save'
      ? [model.kind === 'sticker' ? 'Save sticker' : 'Save image', viewerMenuItems.save[1]]
      : [model.kind === 'sticker' ? 'Close sticker' : 'Close the photo', viewerMenuItems.close[1]];
    return menuItemMarkup('data-viewer-action', action, t(label), icon);
  }).join('');
  menu.setAttribute('aria-label', `${t('Viewer actions')}: ${t(model.kind === 'sticker' ? 'Sticker' : 'Photo')}`);
  menu.hidden = false;
  placePopupMenu(menu, point, (anchor || box).getBoundingClientRect());
  focusMenuFirst(menu);
  return true;
}

// The viewer's Save is an export like any other: it asks the core when it is
// used, and it writes the message's own picture rather than the copy the viewer
// happens to be drawing. A save that cannot be authorised writes nothing.
async function saveViewerImage(target) {
  if (!viewerMenuCurrent(target)) return;
  // The menu target wraps the viewer's target; the message is the viewer's.
  const shown = target.viewer;
  const message = { peer_key: shown.peer, msg_id: shown.id, photo_revision: shown.revision, media_kind: shown.kind };
  const intent = ++exportIntent;
  const scope = chatMenuScope(), load = state.chatLoad;
  const verdict = await messageProtection(message);
  if (intent !== exportIntent || !viewerMenuCurrent(target)) return;
  if (verdict.state !== 'allowed') {
    toast(verdict.reason || t('This message is protected and cannot be copied.'), true);
    return;
  }
  // The answer is written to the row and to the viewer's own snapshot of it,
  // together: the snapshot is what the viewer compares against to decide the
  // photo is still the one it opened, and updating one without the other would
  // make the viewer think its target had been replaced.
  const row = state.messages.find(m => m.peer_key === message.peer_key && m.msg_id === message.msg_id);
  if (row) row.noforwards = verdict.state;
  if (shown) shown.noforwards = verdict.state;
  const saved = await saveMessageImage(message,
    exportStillCurrent({ message, state: verdict.state, intent, scope, load, peer: message.peer_key,
      revision: String(message.photo_revision || '') }),
    `uno-${target.kind === 'sticker' ? 'sticker' : 'photo'}`);
  if (saved === 'saved' && intent === exportIntent) toast(t('Photo saved.'));
}


/* ---------- the menu every other surface gets ---------- */


// WebView2's own menu is off, so a right-click the app does not answer does
// nothing at all. The specific menus above deliberately pass over a link, a
// photo, a video or voice card and a selection - those are the surfaces a
// person right-clicks most - so this one answers them, and only with what the
// surface can really do.
let surfaceMenuTarget = null;

function closeSurfaceMenu(restore = false) {
  const target = surfaceMenuTarget;
  if (!target) return;
  surfaceMenuTarget = null;
  $('#surface-menu').hidden = true;
  $('#surface-menu').replaceChildren();
  if (restore && target.origin?.isConnected) target.origin.focus({ preventScroll: true });
}

// What the menu was opened on, not what the window happens to be showing when a
// person picks an item. An account switch, a chat switch or a reload between the
// right-click and the pick retires the menu rather than acting on whatever is
// current: the clipboard and the photo bytes belong to the chat the menu was
// opened in.
function surfaceMenuContext() {
  return { account: signedInAccount(), scope: chatMenuScope(), chat: state.active, load: state.chatLoad };
}

function surfaceMenuCurrent(target) {
  if (!target) return false;
  if (accountView.changing || state.status?.state !== 'ready') return false;
  return target.account === signedInAccount() && target.scope === chatMenuScope() &&
    target.chat === state.active && target.load === state.chatLoad;
}

// rowsInRange names the messages a selection actually covers. A selection that
// touches no message row has no row to ask about; one that touches several is
// refused as a whole if any of them may not leave the app.
function rowsInRange(range) {
  const box = $('#messages');
  if (!box || !range) return { rows: [], unresolved: 0 };
  const covered = [...box.querySelectorAll('.msg[data-id]')].filter(row => range.intersectsNode(row));
  // A row the window cannot name is not a row it may copy: dropping it would
  // leave the rest of the selection looking like the whole of it, so it is
  // counted and the copy is refused while any of them is unresolved.
  const rows = covered.map(row => surfaceMenuRow(row));
  return { rows: rows.filter(Boolean), unresolved: rows.filter(row => !row).length };
}

function surfaceMenuModel(event) {
  const selected = window.getSelection();
  if (selected && !selected.isCollapsed && String(selected).trim()) {
    const covered = rowsInRange(selected.getRangeAt(0));
    return { kind: 'selection', text: String(selected), rows: covered.rows, unresolved: covered.unresolved,
      origin: event.target instanceof Element ? event.target : null };
  }
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (link) {
    const href = link.getAttribute('href') || '';
    if (!/^(https?:\/\/|mailto:|tel:)/i.test(href) && !/^t\.me\//i.test(href)) return null;
    return { kind: 'link', href, row: surfaceMenuRow(link), origin: link };
  }
  const image = event.target instanceof Element ? event.target.closest('img[data-media], .shot img') : null;
  if (image) {
    // The same proof the viewer works from: a message this window holds, not a
    // one-time item, not removed, not no-forwards, and a picture it can draw.
    // An image the app cannot prove is offered nothing at all.
    const message = surfaceMenuRow(image);
    // ttl and deleted are real and the store keeps both, so a one-time or
    // removed picture is not offered a menu at all. noforwards is kept too now,
    // and it is read where the export happens rather than here: the menu is
    // offered on an unknown so the core can be asked, and the core's answer is
    // what authorises the copy.
    if (!message || message.ttl || message.deleted || !viewerImage(message)) return null;
    return { kind: 'image', image, message, origin: image };
  }
  // A playing video is a real element in the conversation, and the engine's
  // menu is off, so without this a right-click on it answers nothing at all.
  // It gets the one thing the player cannot do for itself: save the file.
  // A playing video gets the one action the app can actually authorise: the
  // download that already exists on the video card. It is not a copy made here;
  // it asks the core, and the core asks Telegram and refuses a protected or
  // one-time video. A menu item that went straight at the bytes would have no
  // such check, which is why a picture gets none of this.
  const player = event.target instanceof Element ? event.target.closest('video') : null;
  if (player) {
    const message = surfaceMenuRow(player);
    if (!message || !videoSaveEligible(message)) return null;
    const save = $('button[data-video-save]', player.closest('.msg[data-id]') || player.parentElement);
    if (!save) return null;
    return { kind: 'video', player, message, save, origin: player };
  }
  // The conversation behind the messages: the two things it can really do.
  // Paste is the one a person expects there, and Select all only exists when
  // there is something to select.
  // A text field gets the field's own menu: cut and copy when something is
  // selected in it, paste and select all always. The engine's menu used to do
  // this and it is off, so the field would otherwise answer nothing.
  const field = event.target instanceof Element
    ? event.target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])') : null;
  if (field) {
    const actions = [];
    // A textarea keeps its selection to itself: window.getSelection() does not
    // see it, so the field's own offsets are the answer there.
    const picked = window.getSelection();
    const inside = typeof field.selectionStart === 'number'
      ? field.selectionStart !== field.selectionEnd
      : Boolean(picked && !picked.isCollapsed && field.contains(picked.anchorNode));
    if (inside) actions.push('cut', 'copy');
    const value = typeof field.value === 'string' ? field.value : field.textContent || '';
    // Paste is offered on the strength of what the page knows, never by reading
    // the clipboard to decide whether to draw an item: the clipboard is touched
    // when Paste is chosen, and not before. Select all needs words in the field,
    // which the page can see.
    return { kind: 'editing', field, actions, hasText: Boolean(value.trim()), origin: field };
  }
  // A video or voice card's own control is not the conversation background: its
  // menu is the message's, and where the message cannot offer one the control
  // keeps the engine's. Falling through to the pane menu would put Paste and
  // Select all over a play button.
  const control = event.target instanceof Element
    ? event.target.closest('video, audio, .play') : null;
  if (control) return null;
  const pane = event.target instanceof Element
    ? event.target.closest('#messages, .chat-pane, #chat-empty') : null;
  if (pane && state.active) {
    const actions = ['paste'];
    if ($('#messages') && $('#messages').textContent.trim()) actions.push('select-all');
    return { kind: 'pane', actions, origin: pane };
  }
  return null;
}


function surfaceMenuRow(image) {
  const row = image.closest('.msg[data-id]');
  if (!row || !state.active) return null;
  const id = Number(row.dataset.id);
  return state.messages.find(m => m.msg_id === id && m.peer_key === state.active) || null;
}

async function surfaceMenuAction(action) {
  const target = surfaceMenuTarget;
  if (!target) return;
  // The account, the chat and the load the menu was opened in. If any of them
  // has changed, the menu is retired and nothing happens: acting on what is
  // current now would put this chat's text into another one.
  if (!surfaceMenuCurrent(target)) { closeSurfaceMenu(false); return; }
  if (action === 'paste') {
    const field = target.field || $('#composer');
    closeSurfaceMenu(true);
    try {
      const text = await navigator.clipboard.readText();
      // The clipboard resolves after the await, so the context is checked again
      // here, and the text only ever goes into the field the menu was opened on.
      if (!surfaceMenuCurrent(target) || !field || !field.isConnected) { toast(t('Nothing to paste'), true); return; }
      if (!text) { toast(t('Nothing to paste'), true); return; }
      if (field) field.focus({ preventScroll: true });
      insertAtCursor(field || $('#composer'), text);
    } catch (err) {
      toast(t('Nothing to paste'), true);
    }
    return;
  }
  // A field's Cut and Copy go through the field's own selection. A link or a
  // selection is not a field, and used to fall into this branch and do nothing:
  // the copy below was unreachable. The branch now says what it acts on.
  if ((action === 'cut' || action === 'copy') && target.kind === 'editing' && target.field) {
    const field = target.field;
    closeSurfaceMenu(true);
    if (!field.isConnected) return;
    field.focus({ preventScroll: true });
    try {
      document.execCommand(action);
    } catch (err) {
      toast(t(action === 'cut' ? 'Could not cut' : 'Could not copy'), true);
    }
    return;
  }
  if (action === 'select-all' && target.kind === 'editing') {
    const field = target.field;
    closeSurfaceMenu(true);
    if (field) {
      field.focus({ preventScroll: true });
      if (typeof field.select === 'function') field.select();
      else document.execCommand('selectAll');
    }
    return;
  }
  if (action === 'select-all') {
    closeSurfaceMenu(true);
    const box = $('#messages');
    if (!box) return;
    const range = document.createRange();
    range.selectNodeContents(box);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return;
  }
  if (action === 'copy') {
    const text = target.kind === 'selection' ? target.text : target.href;
    // Words selected out of the conversation are content, so the rows they came
    // from are asked about before anything is written; a link inside a message
    // is the same words. A link that belongs to no message has no row to ask
    // about and is copied as it always was.
    const rows = target.kind === 'selection' ? (target.rows || []) : [];
    const row = target.kind === 'link' ? (target.row || null) : null;
    const intent = ++exportIntent;
    closeSurfaceMenu(true);
    if (target.kind === 'selection' && target.unresolved > 0) {
      toast(t('Could not check whether this message may be copied.'), true);
      return;
    }
    if (rows.length) {
      const verdict = await selectionExportVerdict(rows[0].peer_key, rows);
      // The answer is about the chat and the account the menu was built in, so
      // the window is checked again after it arrives: a copy must not write
      // into a chat, or an account, that replaced the one it asked about.
      if (intent !== exportIntent || !surfaceMenuCurrent(target)) return;
      if (!verdict.ok) { toast(verdict.reason, true); return; }
    }
    if (row) {
      const verdict = await messageProtection(row);
      if (intent !== exportIntent || !surfaceMenuCurrent(target)) return;
      if (verdict.state !== 'allowed') {
        toast(verdict.reason || t('This message is protected and cannot be copied.'), true);
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast(t('Copied'));
    } catch (err) {
      toast(t('Could not copy'), true);
    }
    return;
  }
  if (action === 'open') {
    const href = target.href;
    closeSurfaceMenu(true);
    if (/^t\.me\//i.test(href) || /^https?:\/\/t\.me\//i.test(href)) void openLink(href);
    else openExternal(href);
    return;
  }
  if (action === 'browser') {
    const href = target.href;
    closeSurfaceMenu(true);
    openExternal(href);
    return;
  }
  if (action === 'view') {
    const row = surfaceMenuRow(target.image);
    closeSurfaceMenu(true);
    if (row) openViewer(row);
    else toast(t('That photo cannot be opened here.'), true);
    return;
  }
  if (action === 'save' && target.kind === 'video') {
    const save = target.save;
    closeSurfaceMenu(true);
    // The same button the card carries, so the same request goes to the core and
    // the core's own check decides whether this video may be saved.
    if (!save || !save.isConnected || !videoSaveEligible(target.message)) return;
    void saveVideo(save);
    return;
  }
  // No save or copy for a picture: the cache does not keep the protection flag,
  // so the app cannot tell one that may not be copied from any other, and a copy
  // made here would bypass the check the video route goes through. The items come
  // back when the flag is stored, which is its own PR.
}


// A picture the page already holds as bytes is saved from those bytes; nothing
// is fetched to save it.
// messageProtection asks the core whether this message may leave the app. The
// answer is the core's, not the page's: the page does not decide, cannot invent
// it, and treats anything it does not understand as unknown. Unknown withholds.
//
// It goes through api(), which is the bridge in the installed shell and a plain
// request in a browser. A raw fetch here would reach nothing in the real app -
// the shell's own protocol serves assets and answers the core over the bridge -
// so every native export would have been refused as unknown while the fixture
// passed.
async function messageProtection(message) {
  const unknown = { state: 'unknown', reason: t('Could not check whether this message may be copied.') };
  try {
    const body = await api('/api/message-protection', {
      method: 'POST',
      body: JSON.stringify({ peer: message.peer_key, msg_id: message.msg_id,
        revision: String(message.photo_revision || '') }),
    });
    const state = body && body.state;
    if (state !== 'allowed' && state !== 'protected' && state !== 'unknown') return unknown;
    // Keep the page's own copy honest, so the next menu built for this row does
    // not have to ask again and cannot offer what the core has just refused.
    message.noforwards = state;
    return { state, reason: (body && body.reason) || '' };
  } catch (err) {
    return unknown;
  }
}

// A selection is one action, so it is answered as one request rather than a
// queue of them. A message missing from the answer is unknown, and unknown
// withholds exactly as protected does.
async function messageProtections(peer, messages) {
  const ids = messages.map(m => m.msg_id).filter(id => Number.isSafeInteger(id) && id > 0 && id <= 2147483647);
  const states = new Map();
  if (!peer || !ids.length) return states;
  try {
    const revisions = {};
    for (const m of messages) revisions[String(m.msg_id)] = String(m.photo_revision || '');
    const body = await api('/api/message-protection', {
      method: 'POST', body: JSON.stringify({ peer, ids, revisions }),
    });
    const answered = (body && body.states) || {};
    for (const id of ids) {
      const state = answered[String(id)];
      states.set(id, state === 'allowed' || state === 'protected' ? state : 'unknown');
    }
  } catch (err) {
    for (const id of ids) states.set(id, 'unknown');
  }
  return states;
}

// selectionExportVerdict decides for a whole selection at once. If any row in it
// may not leave the app, none of it does: copying the allowed rows and dropping
// the rest would leave someone believing they copied everything.
async function selectionExportVerdict(peer, rows) {
  if (!rows.length) return { ok: false, reason: t('Could not check whether this message may be copied.') };
  const states = await messageProtections(peer, rows);
  for (const row of rows) {
    if (states.get(row.msg_id) !== 'allowed') {
      return { ok: false, reason: t('One of these messages is protected and cannot be copied.') };
    }
  }
  return { ok: true };
}

// exportStillCurrent is what an export asks immediately before it writes. It is
// not only "is this the same message": identity is not permission. A message
// that became protected, or was removed, or turned one-time, while the bytes
// were in flight must not be written, and the revision alone would never say so.
function exportStillCurrent({ message, state: verdictState, intent, scope, load, peer, revision }) {
  return () => {
    if (intent !== exportIntent || accountView.changing) return false;
    if (scope !== chatMenuScope() || load !== state.chatLoad || peer !== state.active) return false;
    const row = state.messages.find(m => m.peer_key === peer && m.msg_id === message.msg_id);
    if (!row || row.deleted || row.ttl || row.media_kind !== message.media_kind) return false;
    if (String(row.photo_revision || '') !== revision) return false;
    // The answer that opened this export has to still be the answer: allowed,
    // and the row still allowed rather than protected or unknown.
    return verdictState === 'allowed' && row.noforwards === 'allowed';
  };
}

// Every export takes a ticket. The clipboard and the download are one thing
// each, so the newest action owns them: an answer that arrives late - after a
// newer copy has already written - must not write, and must not report success
// for something it no longer owns.
let exportIntent = 0;

// exportWithPermission is the only way text or a picture leaves the app. The
// check happens here, when the action is used, rather than when the menu was
// offered: a menu built before the answer arrived, or before the message
// changed, must not act on what it was told then.
async function exportWithPermission(message, action, row) {
  const intent = ++exportIntent;
  const peer = message.peer_key;
  const scope = chatMenuScope(), load = state.chatLoad;
  const revision = String(message.photo_revision || '');
  const text = message.text || '';
  const verdict = await messageProtection(message);
  // A newer export owns the clipboard now, so this one says nothing at all -
  // neither a write nor a late "Copied" over the newer result.
  if (intent !== exportIntent) return;
  // The answer is about the row as it was when the question was asked. If the
  // window, the chat, the load or the row itself moved while it was out, the
  // answer is about something that is no longer on screen.
  const now = state.messages.find(m => m.peer_key === peer && m.msg_id === message.msg_id);
  const moved = !now || now.deleted || now.ttl || accountView.changing || scope !== chatMenuScope() ||
    load !== state.chatLoad || now.media_kind !== message.media_kind ||
    String(now.photo_revision || '') !== revision || (now.text || '') !== text || now.noforwards !== verdict.state;
  if (moved) {
    toast(t('Could not confirm the result. Check the chat before trying again.'), true);
    return;
  }
  if (verdict.state !== 'allowed') {
    toast(verdict.reason || t('This message is protected and cannot be copied.'), true);
    return;
  }
  const src = $('.shot img[data-media]', row)?.currentSrc || $('.shot img[data-media]', row)?.src || '';
  if (action === 'copy_text') {
    navigator.clipboard.writeText(message.text || '').then(() => toast(t('Copied')), () => toast(t('Could not copy'), true));
    return;
  }
  if (action === 'copy_image') {
    const copied = await copyMessageImage(message,
      exportStillCurrent({ message, state: verdict.state, intent, scope, load, peer, revision }));
    // Only the newest copy says anything: a stale one has already given up.
    if (copied === 'copied' && intent === exportIntent) toast(t('Copied'));
    return;
  }
  if (action === 'save_media') {
    const saved = await saveMessageImage(message,
      exportStillCurrent({ message, state: verdict.state, intent, scope, load, peer, revision }));
    if (saved === 'saved' && intent === exportIntent) toast(t('Photo saved.'));
  }
}

// copyMessageImage puts the original picture on the clipboard. The image a row
// draws is a small preview on purpose - it is what makes a long conversation
// cheap to show - and copying that hands someone a thumbnail that looks like a
// photo until they paste it. So the bytes come from the message's own media,
// at the size Telegram sent, and the copy says nothing until they have arrived.
//
// It is re-encoded as PNG because that is what the clipboard takes here: a JPEG
// offered as image/jpeg is refused, which is why the JPEG path used to copy
// nothing at all. Re-encoding keeps the original's own pixels and dimensions;
// it is not a downscale.
async function copyMessageImage(message, current) {
  // The answer arrives before the bytes do, and the bytes take a fetch, a decode
  // and an encode. `current` is the caller's statement that this copy still owns
  // the clipboard and still belongs to the row on screen; it is asked again at
  // every point where a switch could have happened, and the last ask is
  // immediately before the write, which is the only one that can prevent it.
  const check = () => (typeof current === 'function' ? current() : true);
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    toast(t('Could not copy the image.'), true);
    return 'failed';
  }
  const path = `/api/media-b64?peer=${encodeURIComponent(message.peer_key)}&id=${encodeURIComponent(message.msg_id)}` +
    (message.photo_revision ? `&rev=${encodeURIComponent(message.photo_revision)}` : '');
  let blob = null;
  try {
    const body = await api(path);
    const binary = atob((body && body.data) || '');
    if (!binary.length) throw new Error('no bytes');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    blob = new Blob([bytes], { type: (body && body.mime) || 'image/jpeg' });
  } catch (err) {
    toast(t('Could not copy the image.'), true);
    return 'failed';
  }
  if (!check()) return 'stale';
  let png = null;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    if (typeof bitmap.close === 'function') bitmap.close();
    png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch (err) {
    png = null;
  }
  if (!png) {
    toast(t('Could not copy the image.'), true);
    return 'failed';
  }
  if (!check()) return 'stale';
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return 'copied';
  } catch (err) {
    toast(t('Could not copy the image.'), true);
    return 'failed';
  }
}

// saveMessageImage writes the message's own picture to a file, the same bytes
// Copy image puts on the clipboard. It used to write the row's preview, which
// meant the same photo saved as two different pictures depending on where the
// save came from.
async function saveMessageImage(message, current, prefix) {
  const check = () => (typeof current === 'function' ? current() : true);
  const path = `/api/media-b64?peer=${encodeURIComponent(message.peer_key)}&id=${encodeURIComponent(message.msg_id)}` +
    (message.photo_revision ? `&rev=${encodeURIComponent(message.photo_revision)}` : '');
  let blob = null;
  let mime = 'image/jpeg';
  try {
    const body = await api(path);
    const binary = atob((body && body.data) || '');
    if (!binary.length) throw new Error('no bytes');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    mime = String((body && body.mime) || 'image/jpeg').toLowerCase();
    blob = new Blob([bytes], { type: mime });
  } catch (err) {
    toast(t('Could not save the image.'), true);
    return 'failed';
  }
  if (!check()) return 'stale';
  const subtype = mime.split('/')[1] || 'jpeg';
  const ext = /^[a-z0-9]+$/.test(subtype) ? (subtype === 'jpeg' ? 'jpg' : subtype) : 'img';
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${prefix || 'uno-photo'}-${message.msg_id}.${ext}`;
  link.hidden = true;
  document.body.append(link);
  try {
    // The write is the click, so the last check is immediately before it.
    if (!check()) { link.remove(); URL.revokeObjectURL(url); return 'stale'; }
    link.click();
  } catch (err) {
    link.remove();
    URL.revokeObjectURL(url);
    toast(t('Could not save the image.'), true);
    return 'failed';
  }
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'saved';
}

// copyDataImage puts a picture's bytes on the clipboard from a data URL the
// page already holds. Nothing in the app uses it now - a row's bytes are the
// preview - and it stays only for the case where the page really does hold the
// original.
function copyDataImage(src) {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(src || ''));
  if (!match) { toast(t('Could not copy the image.'), true); return; }
  let blob = null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    blob = new Blob([bytes], { type: match[1].toLowerCase() });
  } catch (err) {
    blob = null;
  }
  if (!blob) { toast(t('Could not copy the image.'), true); return; }
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    toast(t('Could not copy the image.'), true);
    return;
  }
  navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
    .then(() => toast(t('Copied')), () => toast(t('Could not copy the image.'), true));
}


function bindSurfaceMenu() {
  const menu = $('#surface-menu');
  if (!menu) return;
  // Last, on the document, in the bubble phase: every specific menu above has
  // already run and called preventDefault, so this one only sees what they
  // passed over.
  document.addEventListener('contextmenu', async event => {
    if (!event.isTrusted || event.defaultPrevented) return;
    if (menu.contains(event.target)) return;
    // Shift+F10 and the menu key arrive as a contextmenu event too, with no
    // pointer button behind them. A playing video and its poster own their
    // keyboard: they keep Space, the arrow keys and their own menu key.
    if (event.button !== 2 && event.target instanceof Element && event.target.closest('video, audio, .play')) return;
    const model = surfaceMenuModel(event);
    if (!model) return;
    if (model.kind === 'editing') {
      model.actions.push('paste');
      if (model.hasText) model.actions.push('select-all');
    }
    // Literal t() calls, not a label passed through a variable: the string
    // guard reads the page's own source, and a label it cannot see is a label
    // that ships untranslated.
    const items = model.kind === 'pane' || model.kind === 'editing'
      ? model.actions.map((action) => [action,
        t(action === 'cut' ? 'Cut' : action === 'copy' ? 'Copy' : action === 'paste' ? 'Paste' : 'Select all'), 'copy'])
      : model.kind === 'selection' ? [['copy', t('Copy'), 'copy']]
      : model.kind === 'video' ? [['save', t('Download video'), 'copy']]
      : model.kind === 'link'
        ? [['open', t('Open'), 'open'], ['copy', t('Copy link'), 'copy'], ['browser', t('Open in browser'), 'open']]
        : [['view', t('Open in viewer'), 'open']];
    surfaceMenuTarget = { ...model, ...surfaceMenuContext() };
    menu.innerHTML = items.map(([action, label, icon]) =>
      menuItemMarkup('data-surface-action', action, label, surfaceMenuIcons[icon])).join('');
    menu.setAttribute('aria-label', `${t('Actions')}: ${t(model.kind === 'selection' ? 'Selection'
      : model.kind === 'link' ? 'Link' : model.kind === 'pane' ? 'Conversation'
        : model.kind === 'editing' ? 'Text field' : model.kind === 'video' ? 'Video' : 'Photo')}`);
    menu.hidden = false;
    placePopupMenu(menu, { x: event.clientX, y: event.clientY }, model.origin.getBoundingClientRect());
    focusMenuFirst(menu);
    event.preventDefault();
  });
  menu.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const item = event.target.closest('[data-surface-action]');
    if (!item) return;
    void surfaceMenuAction(item.dataset.surfaceAction);
  });
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) closeSurfaceMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target)) closeSurfaceMenu(false);
  });
  bindPopupMenuKeys(menu, restore => closeSurfaceMenu(restore));
  window.addEventListener('resize', () => closeSurfaceMenu(true));
}

const surfaceMenuIcons = {
  copy: '<rect x="8.4" y="8.4" width="11.2" height="11.2" rx="2.4"/><path d="M15.6 8.4V6.6a2.4 2.4 0 0 0-2.4-2.4H6.6a2.4 2.4 0 0 0-2.4 2.4v6.6a2.4 2.4 0 0 0 2.4 2.4h1.8"/>',
  open: '<path d="M13.6 4.4h6v6"/><path d="M19.6 4.4 10.4 13.6"/><path d="M18.2 14.2v3.9a1.9 1.9 0 0 1-1.9 1.9H5.9A1.9 1.9 0 0 1 4 18.1V7.7a1.9 1.9 0 0 1 1.9-1.9h3.9"/>',
};

function bindViewerMenu() {
  const viewer = $('#viewer');
  const menu = $('#viewer-menu');
  if (!viewer || !menu) return;
  viewer.addEventListener('contextmenu', event => {
    if (!event.isTrusted || event.target.closest('#viewer-menu')) return;
    if (event.target.closest('a, input, textarea, select, [contenteditable]')) return;
    if (window.getSelection()?.isCollapsed === false) return;
    const point = { x: event.clientX, y: event.clientY };
    if (showViewerMenu(point, event.target.closest('button'))) event.preventDefault();
  });
  viewer.addEventListener('keydown', event => {
    if (!event.isTrusted || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.target.closest('#viewer-menu')) return;
    if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
    if (window.getSelection()?.isCollapsed === false) return;
    if (showViewerMenu(null, event.target.closest('button'))) event.preventDefault();
  });
  menu.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const item = event.target.closest('[data-viewer-action]');
    if (!item) return;
    const action = item.dataset.viewerAction;
    const target = viewerMenuTarget;
    const model = viewerMenuCurrent(target) ? viewerMenuModel() : null;
    const allowed = Boolean(model && target.actions.includes(action) && model.actions.includes(action));
    closeViewerMenu(true);
    if (!allowed) return;
    if (action === 'save') { void saveViewerImage(target); return; }
    if (action === 'close') closeViewer(true);
  });
  bindPopupMenuKeys(menu, restore => closeViewerMenu(restore));
  document.addEventListener('pointerdown', event => {
    if (viewerMenuTarget && !menu.contains(event.target)) closeViewerMenu(false);
  });
  document.addEventListener('contextmenu', event => {
    if (viewerMenuTarget && !menu.contains(event.target) && !viewer.contains(event.target)) closeViewerMenu(false);
  });
  window.addEventListener('resize', () => closeViewerMenu(true));
}

function closeViewer(restore = true) {
  closeViewerMenu(false);
  const box = $('#viewer');
  const target = viewerTarget;
  if (!target && !box.open) return;
  viewerTarget = null;
  box.hidden = true;
  if (box.open) box.close();
  delete box.dataset.state;
  const img = $('#viewer-img');
  img.hidden = true;
  img.removeAttribute('src');
  // The next photo opens fitted, not wherever this one was left.
  resetViewerZoom();
  $('#viewer-name').textContent = '';
  $('#viewer-status').textContent = '';
  if (restore && viewerContextCurrent(target)) {
    const row = $(`#messages .msg[data-id="${target.id}"]`);
    const freshOpener = currentViewerMessage(target) && row?.querySelector('[data-view-image]:not([hidden])');
    (freshOpener || $('#messages')).focus({ preventScroll: true });
  }
}

function bindPhotoViewer() {
  const viewer = $('#viewer');
  const history = $('#messages');
  viewer.addEventListener('click', event => {
    if (!event.isTrusted) return;
    if (event.target.id === 'viewer' || event.target.id === 'viewer-stage' || event.target.id === 'viewer-close') closeViewer();
    if (event.target.id === 'viewer-retry' && viewerTarget) void loadViewerImage(viewerTarget, true);
    if (event.target.closest('#viewer-prev')) stepViewer(-1);
    if (event.target.closest('#viewer-next')) stepViewer(1);
  });
  viewer.addEventListener('cancel', event => {
    event.preventDefault();
    closeViewer();
  });
  // A reloaded or edited row can revoke or replace what the viewer opened.
  // Never show the old response under a newer caption or in another account.
  new MutationObserver(() => refreshOpenViewer()).observe(history, { childList: true, subtree: true });
}

// jumpToMessage loads until the message is on screen, then marks it. A link
// that points into a long chat has to land on the message, not on the chat.
async function jumpToMessage(id, missingText) {
  const load = state.chatLoad;
  // A jump that fails must not leave the reader at the bottom of the chat with
  // nothing said, so the position is remembered and restored on the way out.
  const box = $('#messages');
  const from = box ? box.scrollTop : 0;
  const missing = missingText || 'That message is further back than this build can scroll. Open the chat and scroll up.';
  // Loading pages moves the reader. Putting the position back once is not
  // enough: the render that follows the last page settles afterwards, so the
  // restore is repeated across the next frame and once more after it settles.
  const putBack = () => {
    if (!box || load !== state.chatLoad) return;
    box.scrollTop = from;
    requestAnimationFrame(() => { if (box && load === state.chatLoad) box.scrollTop = from; });
    setTimeout(() => { if (box && load === state.chatLoad) box.scrollTop = from; }, 260);
  };
  for (let i = 0; i < 20; i++) {
    if (state.messages.some((m) => m.msg_id === id)) break;
    if (!state.hasMore) break;
    await loadOlder();
    if (load !== state.chatLoad) return;
  }
  const row = document.querySelector(`.msg[data-id="${id}"]`);
  if (!row) {
    // The message is in memory but the window is elsewhere: put the window on
    // it rather than telling the reader to scroll.
    const idx = state.messages.findIndex((m) => m.msg_id === id);
    if (idx < 0) {
      putBack();
      toast(missing);
      return;
    }
    renderMessages(idx);
  }
  const landed = document.querySelector(`.msg[data-id="${id}"]`);
  if (!landed) {
    putBack();
    toast(missing);
    return;
  }
  landed.scrollIntoView({ block: 'center' });
  landed.classList.add('linked');
  setTimeout(() => landed.classList.remove('linked'), 2400);
}

function openExternal(url) {
  // Web links go to the browser, mail and phone links go to the mail and phone
  // apps. Anything else is not a thing this app opens.
  if (!/^(https?:\/\/|mailto:|tel:)/i.test(url)) {
    toast(t('That link cannot be opened.'), true);
    return;
  }
  if (useBridge()) {
    bridge.request('/__shell/open', 'POST', { url }).catch(() => toast(t('Could not open that link.'), true));
    return;
  }
  window.open(url, '_blank', 'noopener');
}

function bindTitlebar() {
  const send = (action) => {
    if (useBridge()) bridge.request('/__shell/window', 'POST', { action }).catch(() => {});
  };
  const min = $('#tb-min'), max = $('#tb-max'), close = $('#tb-close');
  if (min) min.addEventListener('click', () => send('minimize'));
  if (max) max.addEventListener('click', () => send('maximize'));
  if (close) close.addEventListener('click', () => send('close'));
}

function bindLinks() {
  const invite = $('#chat-invite');
  $('#chat-invite-cancel').addEventListener('click', () => closeChatInvite(true));
  $('#chat-invite-join').addEventListener('click', confirmChatInvite);
  invite.addEventListener('cancel', event => {
    event.preventDefault();
    closeChatInvite(true);
  });
  invite.addEventListener('close', () => { if (!invite.open) closeChatInvite(); });
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    // A link that carries download is a save, not a navigation. The browser
    // writes the file itself; routing it to the core would cancel that and
    // report a link that cannot be opened instead - which is what saving a
    // photo from the viewer used to do.
    if (a.hasAttribute('download')) return;
    const internal = a.dataset.telegramLink;
    if (internal) {
      e.preventDefault();
      openLink(internal, a);
      return;
    }
    // Only in-page fragments keep the browser's default action. Every other
    // link, including any non-web scheme, is intercepted here and goes through
    // the core and openExternal's allowlist instead of being followed directly.
    if ((a.getAttribute('href') || '').startsWith('#')) return;
    e.preventDefault();
    openLink(a.href, a);
  });
}

/* ---------- stories: active shelf, viewer and per-story ghost choice ---------- */

// The active-story shelf is separate from chat folders. It loads only after the
// app is signed in, never preloads or marks anything on hover, and a story's
// bytes live only for the open viewer: closing, expiry or an account switch
// clears them. The ghost choice uses the same local mechanism as Uno's hidden
// message read receipts: the core simply does not send stories.readStories or
// stories.incrementStoryViews for a ghost viewing.
const storiesState = { account: '', scope: '', peers: [], requestId: 0 };
let storyPrompt = null;
let storyViewer = null;

function storySortEntries(peers) {
  const latest = (entry) => (entry.stories || []).reduce((m, s) => Math.max(m, Number(s?.date) || 0), 0);
  return peers.slice().sort((a, b) => {
    const ua = a.has_unread === true, ub = b.has_unread === true;
    if (ua !== ub) return ua ? -1 : 1;
    const da = latest(a), db = latest(b);
    if (da !== db) return db - da;
    return String(a.peer.key).localeCompare(String(b.peer.key));
  });
}

function storySlidesFrom(peers) {
  const slides = [];
  for (const entry of peers) {
    for (const story of entry.stories || []) {
      if (!story || !Number.isSafeInteger(story.id) || story.id <= 0) continue;
      slides.push({ peer: entry.peer.key, title: peerTitle(entry.peer), story });
    }
  }
  return slides;
}

function storyEntry(peerKey) {
  return storiesState.peers.find((entry) => entry.peer?.key === peerKey) || null;
}

function storyKnown(peerKey, storyID) {
  const entry = storyEntry(peerKey);
  return !!entry && (entry.stories || []).some((story) => story?.id === storyID);
}

function storyLauncher(peerKey) {
  try {
    return $(`#story-shelf [data-story-peer="${CSS.escape(peerKey)}"]`);
  } catch (e) {
    return null;
  }
}

function syncStoryShelfFolder() {
  const shelf = $('#story-shelf');
  if (!shelf) return;
  const show = !!signedInAccount() && !accountView.changing && state.status?.state === 'ready' &&
    state.folder !== 'archive' && storiesState.account === signedInAccount() && storiesState.peers.length > 0;
  shelf.hidden = !show;
}

function renderStoryShelf() {
  const shelf = $('#story-shelf'), rail = $('#story-shelf-rail');
  if (!shelf || !rail) return;
  const account = signedInAccount();
  const show = !!account && !accountView.changing && state.status?.state === 'ready' &&
    state.folder !== 'archive' && storiesState.account === account && storiesState.peers.length > 0;
  shelf.hidden = !show;
  if (!show) {
    if (rail.childElementCount) rail.replaceChildren();
    return;
  }
  const focused = document.activeElement?.closest('#story-shelf [data-story-peer]')?.dataset.storyPeer || '';
  rail.innerHTML = storiesState.peers.map((entry) => {
    const peer = entry.peer, key = peer.key, title = peerTitle(peer, t('Unnamed'));
    const unread = entry.has_unread === true;
    const count = (entry.stories || []).filter((story) => story && !story.read).length;
    const label = (unread
      ? t('{name}: {count} unread stories').replace('{name}', title).replace('{count}', String(count || 1))
      : t('{name}: no unread stories').replace('{name}', title));
    return `<button type="button" class="story-chip${unread ? ' unread' : ''}" data-story-peer="${esc(key)}" aria-label="${esc(label)}" title="${esc(label)}">` +
      `<span class="story-ring"><span class="avatar story-avatar" style="${avatarStyle(key)}" aria-hidden="true">${esc(initials(title))}</span></span>` +
      `<span class="story-chip-name" dir="auto">${esc(title)}</span></button>`;
  }).join('');
  if (focused) storyLauncher(focused)?.focus({ preventScroll: true });
}

async function loadStories() {
  const account = signedInAccount(), scope = chatMenuScope();
  if (!account || !scope || accountView.changing || state.status?.state !== 'ready') {
    storiesState.requestId++;
    storiesState.account = '';
    storiesState.scope = '';
    storiesState.peers = [];
    renderStoryShelf();
    return;
  }
  if (storiesState.account !== account) {
    storiesState.peers = [];
    storiesState.account = account;
  }
  storiesState.scope = scope;
  const req = ++storiesState.requestId;
  const current = () => req === storiesState.requestId && !accountView.changing &&
    signedInAccount() === account && chatMenuScope() === scope && state.status?.state === 'ready';
  try {
    const view = await api('/api/stories');
    if (!current()) return;
    const peers = (Array.isArray(view?.peers) ? view.peers : []).filter((entry) =>
      entry?.peer?.key && Array.isArray(entry.stories));
    for (const entry of peers) {
      if (!state.peers[entry.peer.key]) state.peers[entry.peer.key] = entry.peer;
    }
    storiesState.peers = storySortEntries(peers);
    renderStoryShelf();
    pruneStoryOverlays();
  } catch (err) {
    if (!current()) return;
    // Stories are an extra on the chat list: offline, an old core or any
    // refusal hides the shelf instead of blocking the chats.
    storiesState.peers = [];
    renderStoryShelf();
  }
}

function clearStoriesView() {
  closeStoryPrompt(false);
  closeStoryViewer(false);
  storiesState.requestId++;
  storiesState.account = '';
  storiesState.scope = '';
  storiesState.peers = [];
  renderStoryShelf();
}

function pruneStoryOverlays() {
  if (storiesState.account !== signedInAccount() || accountView.changing) {
    clearStoriesView();
    return;
  }
  if (storyPrompt && !storyKnown(storyPrompt.peerKey, storyPrompt.storyID)) closeStoryPrompt(false);
  if (storyViewer) {
    const slide = storyViewer.slides[storyViewer.index];
    if (!slide || storiesState.account !== storyViewer.account || !storyKnown(slide.peer, slide.story.id)) {
      closeStoryViewer(false);
    }
  }
}

function storyBackdropClick(dialog, event) {
  if (event.target !== dialog) return false;
  const rect = dialog.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
}

function openStoryPrompt(peerKey, storyID, launcherKey) {
  if (storyPrompt || storyViewer) return;
  const account = signedInAccount(), scope = chatMenuScope();
  if (!account || !scope || accountView.changing || state.status?.state !== 'ready') return;
  if (!storyKnown(peerKey, storyID)) return;
  const entry = storyEntry(peerKey);
  const dialog = $('#story-ghost-confirm');
  if (!dialog || !entry) return;
  storyPrompt = { peerKey, storyID, launcherKey: launcherKey || peerKey, account, scope };
  $('#story-ghost-who').textContent = peerTitle(entry.peer, t('Unnamed'));
  const error = $('#story-ghost-error');
  error.hidden = true;
  error.textContent = '';
  for (const id of ['#story-ghost-cancel', '#story-ghost-normal', '#story-ghost-yes']) $(id).disabled = false;
  // Hide read receipts is on: both buttons then send no receipt, so the only
  // difference left is the view count, and the prompt has to say that. The
  // answer comes from the core, and is refreshed here rather than trusted from
  // whatever Settings last drew.
  const noteFor = () => { $('#story-ghost-hideread').hidden = !ghostState.hide_read; };
  noteFor();
  api('/api/ghost').then((g) => {
    ghostState = { hide_online: !!g.hide_online, hide_read: !!g.hide_read, hide_typing: !!g.hide_typing };
    // Only if the same prompt is still open: a late answer must not rewrite a
    // different story's dialog.
    if (storyPrompt && storyPrompt.storyID === storyID) noteFor();
  }).catch(() => {});
  if (dialog.open) dialog.close();
  dialog.showModal();
  $('#story-ghost-cancel').focus({ preventScroll: true });
}

function closeStoryPrompt(restore = true) {
  const prompt = storyPrompt;
  if (!prompt) return;
  storyPrompt = null;
  const dialog = $('#story-ghost-confirm');
  if (dialog.open) dialog.close();
  if (restore && prompt.account === signedInAccount() && !accountView.changing && state.status?.state === 'ready') {
    const launcher = storyLauncher(prompt.launcherKey);
    if (launcher && !$('#story-shelf').hidden) launcher.focus({ preventScroll: true });
  }
}

function chooseStoryMode(ghost) {
  const prompt = storyPrompt;
  if (!prompt) return;
  if (prompt.account !== signedInAccount() || prompt.scope !== chatMenuScope() ||
      accountView.changing || state.status?.state !== 'ready') {
    closeStoryPrompt(false);
    return;
  }
  closeStoryPrompt(false);
  openStoryViewer(prompt.peerKey, prompt.storyID, { ghost, launcherKey: prompt.launcherKey });
}

function storyViewerCurrent(viewer, token) {
  return storyViewer === viewer && viewer.token === token && !accountView.changing &&
    state.status?.state === 'ready' && viewer.account === signedInAccount() &&
    viewer.scope === chatMenuScope();
}

function storyErrorMessage(err, fallback) {
  const known = new Set([
    'That story is not available.', 'This story has expired.', 'This story list changed. Try again.',
    'Telegram did not confirm the story view.', 'This story has no media to show.',
    'Stories are unavailable right now.', 'Connect to Telegram before opening stories.',
    'This story is no longer available.',
  ]);
  const msg = String(err?.message || '');
  if (known.has(msg)) return msg;
  if (Number.isFinite(err?.retryAfter) && err.retryAfter > 0) {
    return 'Telegram asks you to wait {seconds} seconds.'.replace('{seconds}', String(err.retryAfter));
  }
  return fallback;
}

function openStoryViewer(peerKey, storyID, { ghost = false, launcherKey = peerKey } = {}) {
  if (storyViewer || storyPrompt) return;
  const account = signedInAccount(), scope = chatMenuScope();
  if (!account || !scope || accountView.changing || state.status?.state !== 'ready') return;
  const entry = storyEntry(peerKey);
  if (!entry) { toast(t('That story is not available.'), true); return; }
  // The viewer walks only the chosen peer's stories; another account's or
  // another peer's stories are never mixed into one viewing sequence.
  const slides = [];
  for (const story of entry.stories || []) {
    if (!story || !Number.isSafeInteger(story.id) || story.id <= 0) continue;
    slides.push({ peer: peerKey, title: peerTitle(entry.peer), story });
  }
  const index = slides.findIndex((slide) => slide.story.id === storyID);
  if (index < 0) { toast(t('That story is not available.'), true); return; }
  const dialog = $('#story-viewer');
  if (!dialog) return;
    storyViewer = {
    account, scope, ghost: ghost === true, launcherKey, slides, index, token: 0,
    marked: new Set(), paused: false, sound: false, progressTimer: null, expireTimer: null,
    progressElapsed: 0, progressStartedAt: 0, progressDuration: 5000, blobUrl: '', viewedThrough: index,
  };
  if (dialog.open) dialog.close();
  dialog.showModal();
  $('#story-viewer-close').focus({ preventScroll: true });
  showStorySlide();
}

function clearStoryMedia(viewer = storyViewer) {
  const img = $('#story-viewer-img'), video = $('#story-viewer-video');
  if (viewer) {
    clearInterval(viewer.progressTimer);
    clearTimeout(viewer.expireTimer);
    viewer.progressTimer = null;
    viewer.expireTimer = null;
    if (viewer.blobUrl) { URL.revokeObjectURL(viewer.blobUrl); viewer.blobUrl = ''; }
  }
  if (video) {
    try { video.pause(); } catch (e) { /* ignore */ }
    video.onloadeddata = video.onended = video.ontimeupdate = video.onerror = null;
    video.removeAttribute('src');
    video.hidden = true;
    try { video.load?.(); } catch (e) { /* ignore */ }
  }
  if (img) {
    img.hidden = true;
    img.removeAttribute('src');
  }
}

function closeStoryViewer(restore = true) {
  const viewer = storyViewer;
  if (!viewer) return;
  viewer.token++;
  clearStoryMedia(viewer);
  storyViewer = null;
  $('#story-viewer-progress').replaceChildren();
  $('#story-viewer-caption').hidden = true;
  $('#story-viewer-caption-text').textContent = '';
  const feedback = $('#story-viewer-feedback');
  if (feedback) feedback.hidden = true;
  $('#story-viewer-status').textContent = '';
  const pause = $('#story-viewer-pause');
  if (pause) { pause.disabled = true; pause.textContent = t('Pause'); pause.setAttribute('aria-pressed', 'false'); }
  const sound = $('#story-viewer-sound');
  if (sound) { sound.hidden = true; sound.textContent = t('Unmute'); }
  const dialog = $('#story-viewer');
  if (dialog?.open) dialog.close();
  if (restore && !accountView.changing && state.status?.state === 'ready' && signedInAccount() === viewer.account) {
    const launcher = storyLauncher(viewer.launcherKey);
    if (launcher && !$('#story-shelf').hidden) launcher.focus({ preventScroll: true });
  }
}

function renderStoryProgress() {
  const viewer = storyViewer, box = $('#story-viewer-progress');
  if (!viewer || !box) return;
  box.innerHTML = viewer.slides.map((_, i) =>
    `<span class="story-seg${i < viewer.index ? ' done' : i === viewer.index ? ' active' : ''}"><i></i></span>`).join('');
  paintStoryProgress(0);
}

function paintStoryProgress(ratio) {
  const seg = $('#story-viewer-progress .story-seg.active i');
  if (!seg) return;
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  seg.style.transform = `scaleX(${clamped})`;
}

function showStoryFeedback(token, message, retry) {
  const viewer = storyViewer;
  if (!viewer || viewer.token !== token) return;
  const feedback = $('#story-viewer-feedback'), status = $('#story-viewer-status'), button = $('#story-viewer-retry');
  if (!feedback) return;
  feedback.hidden = false;
  status.textContent = t(message);
  button.hidden = !retry;
  button.textContent = t('Try again');
}

function showStorySlide() {
  const viewer = storyViewer;
  if (!viewer) return;
  const slide = viewer.slides[viewer.index];
  if (!slide) { closeStoryViewer(true); return; }
  clearStoryMedia();
  viewer.token++;
  const token = viewer.token;
  viewer.paused = false;
  viewer.progressElapsed = 0;
  viewer.progressStartedAt = 0;
  viewer.progressDuration = 5000;
  const img = $('#story-viewer-img');
  if (img) { img.hidden = true; img.removeAttribute('src'); }
  const feedback = $('#story-viewer-feedback');
  if (feedback) feedback.hidden = true;
  $('#story-viewer-status').textContent = '';
  $('#story-viewer-retry').hidden = true;
  const pause = $('#story-viewer-pause');
  pause.disabled = true;
  pause.textContent = t('Pause');
  pause.setAttribute('aria-pressed', 'false');
  const sound = $('#story-viewer-sound');
  sound.hidden = true;
  sound.textContent = t('Unmute');
  const avatar = $('#story-viewer-avatar');
  avatar.style.cssText = avatarStyle(slide.peer);
  avatar.textContent = initials(slide.title);
  $('#story-viewer-name').textContent = slide.title;
  $('#story-viewer-mode').textContent = '';
  const total = viewer.slides.length;
  $('#story-viewer-count').textContent = t('Story {n} of {total}')
    .replace('{n}', String(viewer.index + 1)).replace('{total}', String(total));
  if (viewer.index > (viewer.viewedThrough || 0)) viewer.viewedThrough = viewer.index;
  syncStorySlideButtons();
  // A navigation button the last slide hides must not take keyboard focus out
  // of the dialog with it.
  const dialog = $('#story-viewer');
  const active = document.activeElement;
  if (dialog && (!active || active === document.body || !dialog.contains(active) ||
      (active.closest('#story-viewer-prev') && $('#story-viewer-prev').hidden) ||
      (active.closest('#story-viewer-next') && $('#story-viewer-next').hidden))) {
    dialog.focus({ preventScroll: true });
  }
  const caption = String(slide.story.caption || '').trim();
  $('#story-viewer-caption').hidden = !caption;
  $('#story-viewer-caption-text').textContent = caption;
  renderStoryProgress();
  // Both token fields share the same value; keep the load token distinct from
  // the viewer's identity token so a previous download cannot be mistaken for
  // the current slide.
  viewer.token = token;
  if (Number(slide.story.expire_at) > 0) {
    const ms = Number(slide.story.expire_at) * 1000 - Date.now();
    if (ms <= 0) { showStoryFeedback(token, 'This story has expired.', false); return; }
    viewer.expireTimer = setTimeout(() => {
      if (storyViewer === viewer && viewer.token === token) {
        closeStoryViewer(true);
        toast(t('This story has expired.'), true);
      }
    }, Math.min(ms, 2147483647));
  }
  if (slide.story.unavailable || !['photo', 'video'].includes(slide.story.media_kind)) {
    showStoryFeedback(token, 'This story has no media to show.', false);
    return;
  }
  void loadStoryMedia(viewer, slide, token);
}

async function loadStoryMedia(viewer, slide, token) {
  const img = $('#story-viewer-img'), video = $('#story-viewer-video');
  showStoryFeedback(token, 'Loading story…', false);
  const query = `peer=${encodeURIComponent(slide.peer)}&id=${encodeURIComponent(slide.story.id)}`;
  let reply;
  try {
    reply = await api(`/api/story/media?${query}`, { deadlineMs: 120000 });
  } catch (err) {
    if (!storyViewerCurrent(viewer, token)) return;
    showStoryFeedback(token, storyErrorMessage(err, 'Could not show this story.'), true);
    return;
  }
  if (!storyViewerCurrent(viewer, token)) return;
  const mime = String(reply?.mime || '').split(';')[0].trim().toLowerCase();
  if (!reply?.data) { showStoryFeedback(token, 'Could not show this story.', true); return; }
  if (slide.story.media_kind === 'photo') {
    if (!/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(mime)) {
      showStoryFeedback(token, 'Could not show this story.', true);
      return;
    }
    const source = `data:${mime};base64,${reply.data}`;
    const probe = new Image();
    probe.src = source;
    try {
      await probe.decode();
    } catch (err) {
      if (storyViewer === viewer && viewer.token === token) {
        showStoryFeedback(token, 'Could not show this story.', true);
      }
      return;
    }
    // A held frame that arrives after the viewer closed or the account moved
    // must neither be shown nor submit a view.
    if (!storyViewerCurrent(viewer, token)) return;
    img.src = source;
    img.hidden = false;
    $('#story-viewer-feedback').hidden = true;
    storyMediaShown(viewer, slide, token, 5000, false);
    return;
  }
  if (slide.story.media_kind === 'video') {
    if (!/^video\/(mp4|webm)$/.test(mime)) {
      showStoryFeedback(token, 'Could not show this story.', true);
      return;
    }
    const binary = atob(reply.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    viewer.blobUrl = url;
    video.muted = true;
    viewer.sound = false;
    const loaded = await new Promise((resolve) => {
      const ok = () => resolve(true), bad = () => resolve(false);
      video.onloadeddata = ok;
      video.onerror = bad;
      video.src = url;
      try { video.load?.(); } catch (e) { resolve(false); }
    });
    if (!storyViewerCurrent(viewer, token)) return;
    if (!loaded) {
      showStoryFeedback(token, 'Could not show this story.', true);
      return;
    }
    $('#story-viewer-feedback').hidden = true;
    video.hidden = false;
    const sound = $('#story-viewer-sound');
    sound.hidden = false;
    sound.textContent = t('Unmute');
    video.onended = () => {
      if (storyViewer === viewer && viewer.token === token) advanceStory(1);
    };
    video.ontimeupdate = () => {
      if (storyViewer !== viewer || viewer.token !== token) return;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : 0;
      if (duration > 0) viewer.progressDuration = duration;
      paintStoryProgress(duration > 0 ? (video.currentTime * 1000) / duration : 0);
    };
    video.onerror = () => {
      if (storyViewer === viewer && viewer.token === token) showStoryFeedback(token, 'Could not show this story.', true);
    };
    try {
      const played = video.play?.();
      if (played && typeof played.catch === 'function') played.catch(() => { /* first frame stays */ });
    } catch (e) { /* ignore */ }
    storyMediaShown(viewer, slide, token, 0, true);
    return;
  }
  showStoryFeedback(token, 'This story has no media to show.', false);
}

function storyMediaShown(viewer, slide, token, durationMs, isVideo) {
  if (!storyViewerCurrent(viewer, token)) return;
  const pause = $('#story-viewer-pause');
  pause.disabled = false;
  pause.textContent = t('Pause');
  pause.setAttribute('aria-pressed', 'false');
  viewer.paused = false;
  viewer.progressDuration = durationMs || 5000;
  viewer.progressElapsed = 0;
  viewer.progressStartedAt = Date.now();
  if (!isVideo) {
    clearInterval(viewer.progressTimer);
    viewer.progressTimer = setInterval(() => {
      if (storyViewer !== viewer || viewer.token !== token) {
        clearInterval(viewer.progressTimer);
        return;
      }
      if (viewer.paused) return;
      const now = Date.now();
      viewer.progressElapsed += now - viewer.progressStartedAt;
      viewer.progressStartedAt = now;
      const ratio = Math.min(1, viewer.progressElapsed / viewer.progressDuration);
      paintStoryProgress(ratio);
      if (ratio >= 1) {
        clearInterval(viewer.progressTimer);
        viewer.progressTimer = null;
        advanceStory(1);
      }
    }, 100);
  }
  void markStorySeen(viewer, slide, token);
}

function toggleStoryPause() {
  const viewer = storyViewer;
  if (!viewer) return;
  const pause = $('#story-viewer-pause');
  if (pause.disabled) return;
  viewer.paused = !viewer.paused;
  pause.textContent = t(viewer.paused ? 'Resume' : 'Pause');
  pause.setAttribute('aria-pressed', viewer.paused ? 'true' : 'false');
  const video = $('#story-viewer-video');
  if (video && !video.hidden) {
    try {
      if (viewer.paused) video.pause();
      else {
        const played = video.play?.();
        if (played && typeof played.catch === 'function') played.catch(() => { /* stays on frame */ });
      }
    } catch (e) { /* ignore */ }
  } else if (!viewer.paused) {
    viewer.progressStartedAt = Date.now();
  }
}

function toggleStorySound() {
  const viewer = storyViewer, video = $('#story-viewer-video'), sound = $('#story-viewer-sound');
  if (!viewer || !video || video.hidden) return;
  video.muted = !video.muted;
  viewer.sound = !video.muted;
  sound.textContent = t(video.muted ? 'Unmute' : 'Mute');
}

function advanceStory(delta) {
  const viewer = storyViewer;
  if (!viewer) return;
  const next = viewer.index + delta;
  if (next < 0 || next >= viewer.slides.length) return;
  if (viewer.index < (viewer.viewedThrough || 0)) {
    viewer.viewedThrough = viewer.index;
  }
  viewer.index = next;
  showStorySlide();
}

function syncStorySlideButtons() {
  const viewer = storyViewer;
  if (!viewer) return;
  const count = viewer.slides.length;
  $('#story-viewer-prev').hidden = viewer.index <= 0;
  $('#story-viewer-next').hidden = viewer.index >= count - 1;
}

function applyStoryViewResult(peerKey, readMaxID) {
  const entry = storyEntry(peerKey);
  if (!entry) return;
  let changed = false;
  if (Number.isSafeInteger(readMaxID) && readMaxID > (Number(entry.max_read_id) || 0)) {
    entry.max_read_id = readMaxID;
    changed = true;
  }
  const floor = Number(entry.max_read_id) || 0;
  for (const story of entry.stories || []) {
    const read = floor > 0 && story.id <= floor;
    if (story.read !== read) { story.read = read; changed = true; }
  }
  const unread = (entry.stories || []).some((story) => !story.read);
  if (entry.has_unread !== unread) { entry.has_unread = unread; changed = true; }
  if (changed) {
    storiesState.peers = storySortEntries(storiesState.peers);
    renderStoryShelf();
  }
}

async function markStorySeen(viewer, slide, token) {
  if (!storyViewerCurrent(viewer, token)) return;
  const key = `${slide.peer}\n${slide.story.id}`;
  if (viewer.marked.has(key)) return;
  viewer.marked.add(key);
  const ghost = viewer.ghost;
  try {
    const result = await api('/api/stories/view', {
      method: 'POST',
      body: JSON.stringify({ peer: slide.peer, id: slide.story.id, ghost }),
    });
    if (!storyViewerCurrent(viewer, token)) return;
    if (ghost) {
      $('#story-viewer-mode').textContent = t('Uno did not send a view receipt.');
    } else if (result && Number.isSafeInteger(result.read_max_id)) {
      applyStoryViewResult(slide.peer, result.read_max_id);
    }
  } catch (err) {
    if (!storyViewerCurrent(viewer, token)) return;
    viewer.marked.delete(key);
    if (err?.status === 404) {
      closeStoryViewer(true);
      toast(t(storyErrorMessage(err, 'This story is no longer available.')), true);
    }
  }
}

function storyViewerKey(event) {
  if (!storyViewer) return;
  switch (event.key) {
    case 'Escape':
      event.preventDefault();
      closeStoryViewer(true);
      break;
    case 'ArrowLeft':
      event.preventDefault();
      advanceStory(-1);
      break;
    case 'ArrowRight':
      event.preventDefault();
      advanceStory(1);
      break;
    case ' ':
    case 'Spacebar':
      event.preventDefault();
      toggleStoryPause();
      break;
    case 'm':
    case 'M':
      event.preventDefault();
      toggleStorySound();
      break;
    default:
      break;
  }
}

function bindStories() {
  $('#story-shelf-rail')?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-story-peer]');
    if (!chip) return;
    const key = chip.dataset.storyPeer;
    const entry = storyEntry(key);
    if (!entry) return;
    const story = (entry.stories || []).find((s) => s && !s.read) || (entry.stories || [])[0];
    if (!story) return;
    openStoryPrompt(key, story.id, key);
  });
  const prompt = $('#story-ghost-confirm');
  if (prompt) {
    prompt.addEventListener('cancel', (event) => { event.preventDefault(); closeStoryPrompt(true); });
    prompt.addEventListener('click', (event) => { if (storyBackdropClick(prompt, event)) closeStoryPrompt(true); });
  }
  $('#story-ghost-cancel')?.addEventListener('click', () => closeStoryPrompt(true));
  $('#story-ghost-normal')?.addEventListener('click', () => chooseStoryMode(false));
  $('#story-ghost-yes')?.addEventListener('click', () => chooseStoryMode(true));
  const viewer = $('#story-viewer');
  if (viewer) {
    viewer.addEventListener('cancel', (event) => { event.preventDefault(); closeStoryViewer(true); });
    viewer.addEventListener('keydown', storyViewerKey);
    viewer.addEventListener('click', (event) => { if (storyBackdropClick(viewer, event)) closeStoryViewer(true); });
  }
  $('#story-viewer-close')?.addEventListener('click', () => closeStoryViewer(true));
  $('#story-viewer-prev')?.addEventListener('click', () => advanceStory(-1));
  $('#story-viewer-next')?.addEventListener('click', () => advanceStory(1));
  $('#story-viewer-pause')?.addEventListener('click', toggleStoryPause);
  $('#story-viewer-sound')?.addEventListener('click', toggleStorySound);
  $('#story-viewer-retry')?.addEventListener('click', () => { if (storyViewer) showStorySlide(); });
}

/* ---------- wiring ---------- */

let sharedMedia = null;
function bindSharedMedia() {
  if (!window.createSharedMedia) return;
  sharedMedia = window.createSharedMedia({
    t, locale: dateLocale, mediaInfo: mediaInfoOf, duration: mediaDuration, bytes, safeHref,
    canView: viewerCanNavigate,
    capture: visibleMessageAnchors, restore: restoreMessageAnchor,
    captureContext: () => {
      const peer = state.active, account = signedInAccount(), scope = chatMenuScope();
      return peer && account && scope ? { peer, account, scope, load: state.chatLoad } : null;
    },
    current: token => token.peer === state.active && token.account === signedInAccount() &&
      token.scope === chatMenuScope() && token.load === state.chatLoad &&
      state.status?.state === 'ready' && !accountView.changing && !state.selectMode,
    messages: () => state.messages,
    message: id => state.messages.find(m => m.msg_id === id && m.peer_key === state.active),
    thumbnail: (m, revision, current, scope) =>
      mediaSrc(viewerMediaPath(m.peer_key, m.msg_id, true, revision), false, current, scope),
    openPhoto: openViewer,
    openVideo: (m, button) => {
      button.dataset.peer = m.peer_key;
      button.dataset.id = String(m.msg_id);
      openVideoPlayer(button);
    },
    jump: id => {
      landOnMessage(id);
      $('#messages').focus({ preventScroll: true });
    },
  });
}

function bindApp() {
  bindSharedMedia();
  unoUpdates.bind();
  bindPeerProfile();
  bindStories();
  const vaultBtn = $('#btn-vault');
  if (vaultBtn) vaultBtn.addEventListener('click', () => openVault(state.active));
  const vaultClose = $('#vault-close');
  if (vaultClose) vaultClose.addEventListener('click', closeVault);
  $('#vault-index-toggle').addEventListener('click', toggleVaultIndex);
  $('#vault-index-retry').addEventListener('click', () => {
    $('#vault-index-toggle').focus();
    void requestVaultIndex(vaultIndexView);
  });
  const vaultScan = $('#vault-scan');
  if (vaultScan) {
    vaultScan.addEventListener('click', async () => {
      const view = vaultIndexView;
      if (!vaultIndexCurrent(view) || !view.peer || vaultIndexScan) return;
      vaultIndexScan = { peer: view.peer, scope: view.scope, owner: view.owner };
      view.pending = view.data = null;
      view.failed = false;
      renderVaultIndex();
      const scan = vaultIndexScan;
      const current = () => vaultIndexCurrent(vaultIndexView) && vaultIndexMatchesScan(vaultIndexView, scan);
      vaultScan.disabled = true;
      // A previous pause's optional catalogue read must not paint over the
      // new explicit scan, even when the two requests are for the same peer.
      ++vaultState.request;
      vaultPaused = null;
      vaultScan.textContent = t('Scan channel');
      $('#vault-sub').textContent = t('Scanning this channel for the Vault…');
      try {
        const res = await api('/api/vault/scan', { method: 'POST', body: JSON.stringify({ peer: scan.peer }) });
        if (current()) {
          if (res && res.paused === true) {
            vaultPaused = { peer: scan.peer, scope: scan.scope, owner: scan.owner };
            paintVaultPause();
            // The checkpoint is already durable. Release the scan button in
            // finally while the optional local index read settles.
            void refreshVault(res?.scanned);
            return;
          }
          await refreshVault(res?.scanned);
        }
      } catch (err) {
        if (current()) {
          // The duplicate-scan guard may report this known retry instruction.
          // Other raw upstream errors are not user-facing status text.
          $('#vault-sub').textContent = err.message === 'This channel is already scanning. Wait for it to finish and try again.'
            ? t('This channel is already scanning. Wait for it to finish and try again.')
            : t('Uno could not scan this channel. Try again.');
        }
      } finally {
        const refreshIndex = current() && vaultIndexView.expanded;
        vaultIndexScan = null;
        vaultScan.disabled = false;
        if (refreshIndex) void requestVaultIndex(vaultIndexView);
      }
    });
  }
  const vaultBody = $('#vault-body');
  if (vaultBody) {
    vaultBody.addEventListener('click', (ev) => {
      const lookup = ev.target.closest('.vault-tmdb-open');
      if (lookup) { showTMDBLookup(lookup); return; }
      // A whole season: price it first, queue it only on the second press.
      const bulk = ev.target.closest('.vault-bulk');
      if (bulk) {
        ev.preventDefault();
        vaultBulkPreview(bulk);
        return;
      }
      const confirm = ev.target.closest('.vault-bulk-confirm');
      if (confirm) {
        ev.preventDefault();
        const season = confirm.closest('.vault-season');
        const picked = season?.querySelector('.vault-bulk-quality')?.value || '';
        const priced = confirm.dataset.quality || '';
        if (picked !== priced) {
          // The picker moved after the price was shown. Price the new quality
          // rather than queue a set whose cost nobody has seen.
          const bulkButton = season?.querySelector('.vault-bulk');
          if (bulkButton) vaultBulkPreview(bulkButton);
          return;
        }
        vaultBulkQueue(confirm, priced);
        return;
      }
      const cancel = ev.target.closest('.vault-bulk-cancel');
      if (cancel) {
        ev.preventDefault();
        const panel = vaultBulkPanel(cancel);
        if (panel) { panel.hidden = true; panel.replaceChildren(); }
        return;
      }
      const btn = ev.target.closest && ev.target.closest('.vault-ep');
      if (!btn) return;
      ev.preventDefault();
      queueVaultDownload(btn);
    });
  }
  const downloads = $('#vault-downloads');
  if (downloads) {
    downloads.addEventListener('click', (ev) => {
      const btn = ev.target.closest && ev.target.closest('[data-act]');
      if (!btn) return;
      const row = btn.closest('.download-row');
      if (!row) return;
      downloadAction(row.dataset.id, btn.dataset.act);
    });
  }
  bindSelectionHistory();
  bindSpoilers();
  bindPollVotes();
  const playBox = $('#messages');
  if (playBox) {
    // A receipt or newly cached message may redraw a row while Telegram is
    // preparing its video. Repaint the state on the current row, not the old DOM.
    new MutationObserver(() => {
      if (!videoIntent) return;
      const ui = videoSurface(videoIntent);
      if (!ui || (videoIntent.decoder && !ui.contains(videoIntent.decoder))) stopVideoWait(videoIntent);
      else paintVideoWait(videoIntent, ui);
    }).observe(playBox, { childList: true });
    playBox.addEventListener('click', (ev) => {
      const cancel = ev.target.closest('.video-wait-cancel');
      if (cancel) {
        if (videoIntent && videoSurface(videoIntent)?.contains(cancel)) {
          stopVideoWait(videoIntent, t('Stopped waiting. Press play to try again.'));
        }
        return;
      }
      const btn = ev.target.closest && ev.target.closest('.play');
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      playMedia(btn);
    });
  }
  $('#messages')?.addEventListener('click', ev => {
    const button = ev.target.closest('[data-video-save]');
    if (!button || state.selectMode) return;
    ev.preventDefault();
    ev.stopPropagation();
    void saveVideo(button);
  });
  bindPhotoViewer();
  bindViewerMenu();
  bindSurfaceMenu();
  bindVaultMenu();
  const msgs = $('#messages');
  if (msgs) {
    msgs.addEventListener('click', (e) => {
      if (state.selectMode) return;
      const retry = e.target.closest('[data-retry-media]');
      if (retry) {
        void showInlineImage(retry.closest('.inline-preview'), true);
        return;
      }
      const opener = e.target.closest('[data-view-image]');
      if (!opener || !e.isTrusted || opener.closest('.inline-preview')?.dataset.state !== 'ready') return;
      const id = Number(opener.closest('.msg')?.dataset.id);
      const m = state.messages.find(x => x.msg_id === id && x.peer_key === state.active);
      if (m) openViewer(m);
    });
  }
  const folders = $('#folders');
  // A narrow open chat can temporarily hide the folder strip. Reveal the
  // focused chip if there is one; otherwise reveal the selected folder when
  // the chat list returns. Never scroll keyboard focus back out of view.
  // A resize is not a choice. Revealing the selected folder on every resize
  // threw away the position the person had scrolled the rail to - every window
  // resize, every chat opening or closing - and snapped it back to the applied
  // folder. So the selected folder is revealed only when the strip itself
  // comes back after being hidden, and keyboard focus that is already inside
  // the strip is always followed.
  let foldersShown = folders.getClientRects().length > 0;
  new ResizeObserver(() => {
    const shown = folders.getClientRects().length > 0;
    const cameBack = shown && !foldersShown;
    foldersShown = shown;
    if (!shown) return;
    const focused = document.activeElement;
    if (focused?.parentElement === folders && focused.matches('.chip')) revealFolderChip(folders, focused);
    else if (cameBack) revealFolderChip(folders);
  }).observe(folders);
  folders.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-folder]');
    if (!chip) return;
    closeFolderPreview();
    state.folder = chip.dataset.folder;
    renderDialogs();
    revealFolderChip(folders);
  });

  $('#open-archive').addEventListener('click', () => {
    closeFolderPreview();
    state.folder = 'archive';
    renderDialogs();
    revealFolderChip(folders);
    $('#archive-back').focus({ preventScroll: true });
  });

  // Leaving the archive is one click away from inside it.
  $('#archive-back')?.addEventListener('click', () => {
    if (state.folder !== 'archive') return;
    state.folder = 'all';
    renderDialogs();
    const chip = $$('.chip', $('#folders')).find((element) => element.dataset.folder === 'all');
    if (chip) chip.focus({ preventScroll: true });
  });

  $('#messages').addEventListener('click', (event) => {
    if (event.target.closest('#bot-start')) startCurrentBot();
  });

  $('#bot-link-confirm').addEventListener('click', startLinkedBot);
  $('#channel-join-btn').addEventListener('click', joinPublicChannel);
  $('#folder-add-toggle').addEventListener('click', toggleFolderAddAll);
  $('#folder-add-cancel').addEventListener('click', () => closeFolderAdd());
  $('#folder-add-submit').addEventListener('click', submitFolderAdd);
  $('#folder-add').addEventListener('change', (event) => {
    if (event.target.matches('.folder-add-row input')) folderAddSync();
  });
  $('#folder-add').addEventListener('cancel', (event) => { event.preventDefault(); closeFolderAdd(); });
  $('#bot-link-dismiss').addEventListener('click', () => {
    clearBotLink();
    loadBotIntro();
    $('#composer').focus();
  });
  const composer = $('#composer');
  composer.addEventListener('input', () => {
    composer.style.height = 'auto';
    composer.style.height = Math.min(composer.scrollHeight, 160) + 'px';
    composerTextChanged();
    updateComposerCount();
    scheduleDraftSave();
    maybeSendTyping();
    updateShortcodeSuggest();
  });
  // The mirror follows the textarea's own scroll, so a long draft keeps the
  // styling on the line it belongs to.
  composer.addEventListener('scroll', () => {
    const mirror = $('#composer-mirror');
    if (!mirror) return;
    mirror.scrollTop = composer.scrollTop;
    mirror.scrollLeft = composer.scrollLeft;
  });
  // The composer moves and resizes with the window, the pane and the textarea's
  // own growth; the mirror is placed from that box every time it changes.
  window.addEventListener('resize', () => {
    // A narrower window wraps the draft onto more lines; the box has to grow
    // before the mirror is placed on it, or the last line is cut off.
    if (composer.value) {
      composer.style.height = 'auto';
      composer.style.height = Math.min(composer.scrollHeight, 160) + 'px';
    }
    renderComposerMirror();
    paintJumpOffset();
  });
  // The textarea also grows by itself when a line wraps or the draft gets a
  // line longer; watching its box covers that, the window and the pane alike.
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { renderComposerMirror(); paintJumpOffset(); }).observe(composer);
  }
  // A click on the list must not take focus out of the composer first, or the
  // caret is gone by the time the click lands.
  $('#shortcode-pop').addEventListener('mousedown', (e) => e.preventDefault());
  $('#shortcode-pop').addEventListener('click', (e) => {
    const row = e.target.closest('[data-shortcode]');
    if (!row) return;
    const index = shortcodePicks.indexOf(row.dataset.shortcode);
    if (index >= 0) acceptShortcode(index);
    composer.focus();
  });
  composer.addEventListener('blur', closeShortcode);
  updateComposerCount();
  composer.addEventListener('keydown', (e) => {
    // The four formatting shortcuts. They come before anything else so a
    // browser binding for the same chord never sees them.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.isComposing) {
      const key = e.key.toLowerCase();
      const style = key === 'b' && !e.shiftKey ? 'bold'
        : key === 'i' && !e.shiftKey ? 'italic'
          : key === 'm' && e.shiftKey ? 'code'
            : key === 'b' && e.shiftKey ? 'pre' : '';
      if (style && applyComposerFormat(style)) { e.preventDefault(); return; }
    }
    // Enter confirms an IME candidate rather than sending the current draft.
    // Windows can report the confirmation as an IME-processed key (229)
    // even when composition has already ended.
    if (e.isComposing || e.keyCode === 229 || e.shiftKey) return;
    // The shortcode list is in front of the composer, so the keys that move
    // through it and the key that takes a row belong to it: Enter here picks an
    // emoji, and the message is not sent by the same press.
    if (shortcodePicks.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveShortcode(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (!e.repeat) acceptShortcode();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeShortcode();
        return;
      }
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) sendMessage();
  });
  $('#btn-send').addEventListener('click', sendMessage);
  installVoiceCapture();
  probeVoiceInput();
  navigator.mediaDevices?.addEventListener?.('devicechange', probeVoiceInput);
  $('#btn-mic').addEventListener('click', () => { startVoice(); });
  $('#voice-cancel').addEventListener('click', () => { finishVoice(false); });
  $('#voice-send').addEventListener('click', () => { finishVoice(true); });
  // The bar owns the keys while it is up: Escape throws the recording away,
  // Enter sends it, and neither reaches the editor underneath.
  $('#voice-bar').addEventListener('keydown', (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finishVoice(false);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      // Enter does what the control in front of the person does. On Cancel that
      // is cancelling: sending from a focused Cancel button threw away a
      // recording the person was trying to keep.
      finishVoice(event.target?.id !== 'voice-cancel');
    }
  });
  $('#btn-emoji').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('#emoji-pop');
    if (!pop.hidden) return closeEmoji();
    // Use the same conversation, account and load boundary as the composer.
    emojiCurrent = textSendView(state.active);
    if (!emojiCurrent) return;
    renderEmoji();
    // The sticker picker closes in the other direction; do it here too rather
    // than lean on the outside-click handler, which a stopped click never sees.
    closeStickers();
    pop.hidden = false;
    e.currentTarget.setAttribute('aria-expanded', 'true');
    (emojiButtons()[0] || $('#emoji-search')).focus();
  });
  function dismissOutsideEmoji(e) {
    const pop = $('#emoji-pop');
    // A control that repaints itself while handling the click is detached by the
    // time this listener sees it, and a detached node is not outside the picker.
    if (!e.target.isConnected) return;
    if (!pop.hidden && !pop.contains(e.target) && !$('#btn-emoji').contains(e.target)) closeEmoji();
  }
  document.addEventListener('focusin', dismissOutsideEmoji);
  document.addEventListener('click', dismissOutsideEmoji);
  // The sticker button opens the packs beside the emoji picker, and the two
  // close each other: two popovers over one field is one too many.
  $('#btn-sticker').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('#sticker-pop');
    if (!pop.hidden) return closeStickers(true);
    stickerCurrent = textSendView(state.active);
    if (!stickerCurrent) return;
    closeEmoji();
    closeAttachMenu();
    pop.hidden = false;
    e.currentTarget.setAttribute('aria-expanded', 'true');
    openStickers();
    pop.focus({ preventScroll: true });
  });
  $('#sticker-pop').addEventListener('click', (ev) => {
    const pack = ev.target.closest('[data-sticker-set]');
    if (pack) {
      const id = Number(pack.dataset.stickerSet);
      if (!id || id === stickerOpenSet) return;
      localStorage.setItem(profileKey('sticker-pack'), String(id));
      openStickerSet(id);
      return;
    }
    const sticker = ev.target.closest('button[data-sticker-doc]');
    if (!sticker) return;
    if (!stickerCurrent?.()) return closeStickers();
    sendSticker(sticker.dataset.stickerDoc);
  });
  function dismissOutsideStickers(e) {
    const pop = $('#sticker-pop');
    if (!e.target.isConnected) return;
    if (!pop.hidden && !pop.contains(e.target) && !$('#btn-sticker').contains(e.target)) closeStickers();
  }
  document.addEventListener('focusin', dismissOutsideStickers);
  document.addEventListener('click', dismissOutsideStickers);
  // One plus opens the three ways to send a file, and the silent switch, which
  // is a state rather than an action and so lives inside the menu.
  const attachMenu = $('#attach-menu');
  const attachItems = () => [...attachMenu.querySelectorAll('[role^="menuitem"]')];
  function closeAttachMenu(restoreFocus) {
    if (attachMenu.hidden) return;
    attachMenu.hidden = true;
    $('#btn-plus').setAttribute('aria-expanded', 'false');
    if (restoreFocus) $('#btn-plus').focus();
  }
  function openAttachMenu() {
    attachMenu.hidden = false;
    $('#btn-plus').setAttribute('aria-expanded', 'true');
    attachItems()[0]?.focus({ preventScroll: true });
  }
  $('#btn-plus').addEventListener('click', (event) => {
    event.stopPropagation();
    if (attachMenu.hidden) openAttachMenu();
    else closeAttachMenu(true);
  });
  document.addEventListener('click', (event) => {
    if (!attachMenu.hidden && !attachMenu.contains(event.target) && !$('#btn-plus').contains(event.target)) closeAttachMenu(false);
  });
  attachMenu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeAttachMenu(true); return; }
    const items = attachItems();
    const at = items.indexOf(document.activeElement);
    if (at < 0) return;
    if (event.key === 'Tab') {
      // Tab leaves the menu rather than walking into a list that is about
      // to close; the editor is what comes next in the row.
      event.preventDefault();
      closeAttachMenu(false);
      (event.shiftKey ? $('#btn-plus') : $('#composer')).focus();
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1].focus({ preventScroll: true });
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  });
  $('#btn-attach').addEventListener('click', () => {
    attachmentPicker = attachmentTarget();
    if (!attachmentPicker) return;
    $('#file').accept = 'image/*,video/*';
    $('#file').click();
    closeAttachMenu(false);
  });
  $('#btn-attach-file').addEventListener('click', () => {
    attachmentPicker = attachmentTarget();
    if (!attachmentPicker) return;
    $('#file').accept = '';
    $('#file').click();
    closeAttachMenu(false);
  });
  $('#file').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    const target = attachmentPicker;
    attachmentPicker = null;
    e.target.value = '';
    if (f) void reviewPickedFile(f, target);
  });
  $('#file').addEventListener('cancel', () => { attachmentPicker = null; });
  $('#btn-audio').addEventListener('click', () => {
    audioPicker = attachmentTarget();
    if (!audioPicker) return;
    $('#audio-file').click();
    closeAttachMenu(false);
  });
  $('#btn-silent').addEventListener('click', () => {
    state.silent = !state.silent;
    $('#btn-silent').setAttribute('aria-checked', String(state.silent));
    $('#btn-silent').title = t(state.silent ? 'Sending without sound' : 'Send without sound');
    if (state.silent) $('#btn-silent').dataset.on = '1';
    else delete $('#btn-silent').dataset.on;
  });
  $('#audio-file').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    const target = audioPicker;
    audioPicker = null;
    e.target.value = '';
    if (f) void reviewPickedFile(f, target);
  });
  $('#audio-file').addEventListener('cancel', () => { audioPicker = null; });
  $('#chat-pane').addEventListener('paste', reviewPastedImage);
  bindAttachmentDrop();
  bindAttachmentPreview();
  $('#attachment-cancel').addEventListener('click', discardAttachment);
  $('#attachment-review').addEventListener('cancel', (e) => {
    e.preventDefault();
    if (!pendingAttachment?.sending || pendingAttachment.preparingLarge) discardAttachment();
  });
  $('#attachment-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sendAttachment();
  });
  $('#pinned-jump').addEventListener('click', () => {
    const id = currentBannerPin();
    if (Number.isSafeInteger(id) && id > 0) void jumpToQuote(id);
  });
  $('#pinned-unpin').addEventListener('click', () => {
    const id = currentBannerPin();
    if (Number.isSafeInteger(id) && id > 0) void pinMessage(id, false);
  });
  $('#sel-bar').addEventListener('click', async (e) => {
    const summary = e.target.closest('#sel-delete summary');
    if (summary?.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return; }
    const b = e.target.closest('[data-sel]');
    if (!b || !e.isTrusted || !state.selectMode) return;
    const act = b.dataset.sel;
    if (act === 'cancel') { stopSelect(true); return; }
    const selection = state.selection;
    if (selectionBusy === selection) return;
    const peer = state.active, load = state.chatLoad, scope = chatMenuScope();
    const current = () => state.selectMode && state.selection === selection &&
      peer === state.active && load === state.chatLoad && scope === chatMenuScope();
    const ids = state.messages.filter(m => selection.has(m.msg_id) && selectableMessage(m)).map(m => m.msg_id);
    if (!ids.length || !scope) { toast(t('Select a message first'), true); return; }
    if (act === 'forward') { startForward(ids); return; }
    if (act === 'copy') {
      const chosen = state.messages.filter((m) => ids.includes(m.msg_id));
      const text = chosen.filter((m) => m.text).map((m) => m.text).join('\n');
      if (!text) { toast(t('Nothing to copy'), true); return; }
      // Every row in the selection has to be allowed, and the answer is the
      // core's: a selection is one action, so a member it may not export stops
      // the whole copy rather than being quietly left out of it.
      const intent = ++exportIntent;
      // The rows, not just the selection: a redraw can replace a row's media
      // while the answer is out, and the answer would then be about a picture
      // that is no longer the one on screen.
      const stamp = () => state.messages.filter((m) => ids.includes(m.msg_id))
        .map((m) => `${m.msg_id}:${String(m.photo_revision || '')}`).join(',');
      const before = stamp();
      const verdict = await selectionExportVerdict(peer, chosen);
      if (intent !== exportIntent || !current() || stamp() !== before) return;
      if (!verdict.ok) { toast(verdict.reason, true); return; }
      try {
        await navigator.clipboard.writeText(text);
        if (current()) { toast(t('Copied')); stopSelect(true); }
      } catch (err) { if (current()) toast(t('Could not copy'), true); }
      return;
    }
    if (act !== 'delete-all' && act !== 'delete-me') return;
    const everyone = act === 'delete-all';
    const question = t(everyone ? 'Delete {count} message(s) for everyone?' : 'Delete {count} message(s) for you?')
      .replace('{count}', new Intl.NumberFormat(dateLocale()).format(ids.length));
    if (!confirm(question) || !current()) return;
    selectionBusy = selection;
    $('#sel-bar [data-sel="cancel"]').focus();
    renderSelection();
    try {
      await api('/api/delete', { method: 'POST', body: JSON.stringify({ peer, ids, revoke: everyone }) });
      if (!current()) return;
      state.messages = state.messages.filter((m) => !ids.includes(m.msg_id));
      renderMessages();
      stopSelect(true);
      toast(t('Deleted'));
    } catch (err) {
      if (current()) toast(err.message, true);
    } finally {
      if (selectionBusy === selection) selectionBusy = null;
      if (current()) renderSelection();
    }
  });

  $('#edit-cancel').addEventListener('click', cancelEdit);
  $('#reply-cancel').addEventListener('click', () => {
    state.replyTo = null;
    $('#composer').focus({ preventScroll: true });
    $('#reply-bar').hidden = true;
  });
  $('#messages').addEventListener('focusin', event => {
    const button = event.target;
    if (!button.matches('.inline-key')) return;
    const id = button.closest('.msg')?.dataset.id;
    if (id) inlineFocusViews.set(button, {
      id, account: inlineButtonAccount(), peer: state.active, load: state.chatLoad,
    });
  });
  $('#messages').addEventListener('click', (e) => {
    // A chat that could not load offers the retry where the failure is shown.
    if (e.target.closest('#chat-retry')) {
      reloadCurrentHistory();
      return;
    }
    if (e.target.closest('#history-older')) {
      void loadOlder();
      return;
    }
    const inline = e.target.closest('.inline-key');
    if (inline) {
      if (e.isTrusted) void activateInlineButton(inline);
      return;
    }
    if (state.searchTarget) return;
    const quote = e.target.closest('.quote[data-quote]');
    if (quote) {
      void jumpToQuote(parseInt(quote.dataset.quote, 10));
      return;
    }
    const chip = e.target.closest('.reaction');
    if (chip) {
      // A pill the account may not click carries neither attribute. Without
      // this guard the click would fall through as an empty reaction, which is
      // a removal, so a locked pill would take a reaction off.
      if (!chip.hasAttribute('data-react') && !chip.hasAttribute('data-react-doc')) return;
      const row = chip.closest('.msg');
      toggleReaction(parseInt(row.dataset.id, 10), chip.dataset.react || '', chip.classList.contains('mine'),
        chip.dataset.reactDoc || '');
      return;
    }
    if (state.selectMode && !e.target.closest('.msg-actions')) {
      const row = e.target.closest('.msg');
      if (row) { toggleSelected(parseInt(row.dataset.id, 10)); return; }
    }
    const retryButton = e.target.closest('.msg .bubble .retry');
    if (retryButton) {
      retrySend(parseInt(retryButton.closest('.msg').dataset.id, 10));
      return;
    }
    const menuButton = e.target.closest('[data-act="menu"]');
    if (menuButton) {
      if (e.isTrusted && showMessageMenu(menuButton.closest('.msg'), null, menuButton, e.detail === 0)) e.preventDefault();
      return;
    }
    const btn = e.target.closest('.msg-actions button');
    if (!btn) return;
    const row = btn.closest('.msg');
    const id = parseInt(row.dataset.id, 10);
    if (btn.dataset.act === 'reply') startReply(id);
    if (btn.dataset.act === 'react') openReactionPicker(id);
    if (btn.dataset.act === 'select') startSelect(id);
    if (btn.dataset.act === 'delete') deleteMessage(id, true);
    if (btn.dataset.act === 'delete-me') deleteMessage(id, false);
    if (btn.dataset.act === 'edit') startEdit(id);
    if (btn.dataset.act === 'forward') startForward(id);
    if (btn.dataset.act === 'retry') retrySend(id);
    if (btn.dataset.act === 'copy') {
      // The pill is a button like any other, so it asks where the action is
      // dispatched rather than trusting that the menu would have withheld it.
      const m = state.messages.find((x) => x.msg_id === id);
      if (m && m.text) void exportWithPermission(m, 'copy_text', row);
    }
  });

  const noteUnreadScrollIntent = (event) => {
    const view = unreadJumpView;
    if (!event.isTrusted || !view?.peer.startsWith('channel:') || view.unresolved ||
        view.finalRead || !unreadJumpCurrent(view)) return;
    const box = $('#messages');
    view.scrollIntent = null;
    if (event.type === 'pointerdown') return;
    if (event.type === 'wheel') {
      const step = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? box.clientHeight : 1);
      if (step <= 0 || step >= box.clientHeight) return;
    }
    if (event.type === 'keydown' && (event.defaultPrevented || event.key !== 'ArrowDown' ||
        event.target.closest('button, a, input, textarea'))) return;
    view.scrollIntent = { top: box.scrollTop, until: Date.now() + 500 };
  };
  const historyBox = $('#messages');
  historyBox.addEventListener('wheel', noteUnreadScrollIntent, { passive: true });
  historyBox.addEventListener('touchmove', noteUnreadScrollIntent, { passive: true });
  historyBox.addEventListener('pointerdown', noteUnreadScrollIntent, { capture: true });
  historyBox.addEventListener('keydown', noteUnreadScrollIntent);
  historyBox.addEventListener('scroll', () => {
    // An unread jump sits in real contiguous history, not a search result:
    // walking up asks for older messages like any other chat, and the bar
    // stays until the bottom is reached or Back to latest is chosen.
    if (state.searchTarget && !(unreadJumpView && unreadJumpCurrent(unreadJumpView))) {
      $('#jump').hidden = true; scanVisibleUnread(); return;
    }
    const box = $('#messages');
    if (state.searchTarget) { $('#jump').hidden = true; scanVisibleUnread(); }
    if (box.scrollTop < 120) loadOlder();
    // The bottom of the current DOM window is not the end of history.
    // Extend one contiguous page, not the entire remaining memory cache.
    // Trimming the head must not move the reader past unread intermediate rows.
    // Explicit Latest uses its own bounded render below.
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 200 && state.memTo < state.messages.length) {
      const anchors = visibleMessageAnchors(box);
      appendWindow(state.memTo, Math.min(state.messages.length, state.memTo + MESSAGE_PAGE));
      restoreMessageAnchor(box, anchors);
    }
    // Reaching the bottom of a bounded jump window asks the core for the
    // messages newer than the newest loaded row, so scrolling down from an
    // unread landing walks toward the newest messages instead of stalling at
    // the window's edge.
    // main gates the newer-page fetch on the window actually reaching the end of
    // the messages it holds; the strip's own visibility decision stays in
    // paintJumpVisibility, which asks jumpShouldShow() rather than the scroll
    // position alone.
    const memoryEnd = state.memTo >= state.messages.length;
    if (memoryEnd && box.scrollHeight - box.scrollTop - box.clientHeight < 160) void loadNewer();
    paintJumpVisibility();
    scanVisibleUnread();
  });
  // The list ends at the composer's top edge, so it is told how tall the
  // composer is: its own bottom padding is that height plus the gap, and the
  // padding is inside the scroller, so it paints nothing.
  const composerEl = document.querySelector('.composer');
  const messagesEl = $('#messages');
  if (composerEl && messagesEl && typeof ResizeObserver === 'function') {
    const setComposerSpace = () => messagesEl.style.setProperty('--composer-h', composerEl.offsetHeight + 'px');
    new ResizeObserver(setComposerSpace).observe(composerEl);
    setComposerSpace();
  }
  $('#jump').addEventListener('click', () => {
    // Leaving an unread landing is an explicit exit to the newest messages, the
    // same way out the strip above the history used to give: the landing's
    // window is bounded around the anchor, so scrolling inside it stops at the
    // end of that window instead of at the newest message. Anywhere else the
    // button is what it looks like, a scroll to the bottom of the list.
    const box = $('#messages');
    if (box.querySelector('#chat-retry') || (unreadJumpView && unreadJumpCurrent(unreadJumpView))) {
      if (unreadJumpView) unreadJumpView.scrollIntent = null;
      void openPeer(state.active, 0, null, { latest: true });
      return;
    }
    if (state.memTo < state.messages.length) {
      renderMessages(Math.max(0, state.messages.length - MESSAGE_DOM_CAP));
    }
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: box.scrollHeight, behavior: reduceMotion ? 'instant' : 'smooth' });
  });

  // The rail's Chats button is gone: the sidebar is the list's own chrome now.
  // Choosing the folder you are already in leaves the conversation and returns to
  // the list, which is what that button did, and the draft stays where it was.
  // Capture phase, deliberately: the bubble handlers below switch the folder, so
  // by the time they have run the chip that was clicked always looks like the
  // active one and choosing a DIFFERENT folder would also close the conversation.
  // In the capture phase state.folder is still the folder the person was in.
  $('#folders').addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip || chip.dataset.folder !== state.folder) return;
    if (!$('#app').classList.contains('reading')) return;
    $('#app').classList.remove('reading');
    ($('#chatlist [aria-current="true"]') || $('#chatlist [tabindex="0"]') || chip).focus();
  }, true);
  $('#btn-chat-search').addEventListener('click', () => { if (state.active) openSearch(state.active); });
  const readRetry = document.createElement('button');
  readRetry.type = 'button';
  readRetry.id = 'retry-channel-read';
  readRetry.className = 'link-btn';
  readRetry.hidden = true;
  const readStatus = document.createElement('div');
  readStatus.id = 'channel-read-status';
  readStatus.setAttribute('role', 'status');
  const readContext = document.createElement('div');
  const contextLabel = $('#search-context-label');
  contextLabel.before(readContext);
  readContext.append(contextLabel, readStatus, readRetry);
  readRetry.addEventListener('click', (event) => {
    if (event.isTrusted) void submitChannelFinalRead(unreadJumpView);
  });
  $('#search-latest').addEventListener('click', () => {
    if (!state.active || $('#search-latest').hidden) return;
    if (linkedPostView && !linkedPostCurrent(linkedPostView)) return;
    if (unreadJumpView && !unreadJumpCurrent(unreadJumpView)) return;
    // Leaving an unread jump is an explicit exit to the newest messages: it
    // must not recompute the unread anchor and land in the same window again.
    void openPeer(state.active, 0, null, { latest: true });
  });
  $('#overlay').addEventListener('click', (e) => { if (e.target.id === 'overlay') closeOverlays(); });
  $('#settings').addEventListener('cancel', (e) => {
    e.preventDefault();
    closeOverlays();
  });
  $('#settings').addEventListener('click', (e) => { if (e.target.id === 'settings') closeOverlays(); });
  $('#settings-close').addEventListener('click', closeOverlays);
  bindSettingsTabs();
  $('#download-always-ask').addEventListener('change', event => setDownloadPreference('ask', event.target.checked));
  $('#download-choose-folder').addEventListener('click', () => setDownloadPreference('choose'));
  $('#download-reset-folder').addEventListener('click', () => setDownloadPreference('reset'));
  bindMyProfile();
  $('#tmdb-save').addEventListener('click', () => changeTMDBSettings(false));
  $('#tmdb-remove').addEventListener('click', () => changeTMDBSettings(true));
  $('#tmdb-get-key').addEventListener('click', () => openExternal('https://www.themoviedb.org/settings/api'));

  const sidebarSearch = $('#search');
  const searchClosed = () => $('#overlay').hidden;
  sidebarSearch.addEventListener('click', () => { if (searchClosed()) openSearch(); });
  sidebarSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && searchClosed() && !event.isComposing) {
      event.preventDefault();
      openSearch();
    }
  });
  sidebarSearch.addEventListener('input', (event) => {
    if (!searchClosed() || event.isComposing || !sidebarSearch.value) return;
    // The input can still be focused after Escape. Let typing resume search.
    const value = sidebarSearch.value;
    sidebarSearch.value = '';
    const input = $('#palette-input');
    input.value = value;
    openSearch();
    input.setSelectionRange(value.length, value.length);
  });

  // One walk for both scopes: the rows differ, the keys do not. Returns true
  // when it handled the key, so the caller can fall through to its own rules.
  const walkPaletteRows = (event, rows) => {
    const field = $('#palette-input');
    const focused = document.activeElement;
    const index = rows.indexOf(focused);
    if (index < 0 && (focused !== field || event.key !== 'ArrowDown')) return false;
    let target;
    switch (event.key) {
      case 'ArrowDown': target = Math.min(index + 1, rows.length - 1); break;
      case 'ArrowUp': target = index > 0 ? index - 1 : 'field'; break;
      case 'Home': target = 0; break;
      case 'End': target = rows.length - 1; break;
      default: return false;
    }
    event.preventDefault();
    if (target === 'field') { field.focus({ preventScroll: true }); return true; }
    const row = rows[target];
    if (!row) return false;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  };

  let searchTimer = null;
  $('#palette-input').addEventListener('input', (e) => {
    if (state.forwardID) return;
    clearTimeout(searchTimer);
    if (state.searchScope === 'public') {
      // A directory query is a request to Telegram, so it waits longer than the
      // local search and never runs on every keystroke.
      const view = beginWorldSearch(e.target.value);
      if (view.query.trim()) searchTimer = setTimeout(() => void runWorldSearch(), WORLD_DEBOUNCE_MS);
      return;
    }
    if (state.searchScope === 'everywhere') {
      // The text of a message search is a request to Telegram and can be rate
      // limited per account. Typing only updates the field's own state; Enter
      // is what asks.
      beginEverywhereSearch(e.target.value);
      return;
    }
    const view = beginSearch(e.target.value);
    if (view.query.trim()) searchTimer = setTimeout(() => void runSearch(view), 180);
  });
  $('#palette-input').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (state.searchScope !== 'everywhere' || state.forwardID) return;
    const view = state.everywhereSnapshot;
    if (!everywhereSnapshotCurrent(view) || !view.query.trim()) return;
    event.preventDefault();
    clearTimeout(searchTimer);
    void runEverywhereSearch();
  });
  for (const button of $$('#palette-scopes .palette-scope')) {
    button.textContent = t(button.textContent.trim());
    button.addEventListener('click', () => setSearchScope(button.dataset.scope));
  }

  /* ArrowDown enters from the query. Home, End and modified keys keep
     their usual text-editing behavior there, and only result focus enables
     plain result navigation. */
  $('#overlay').addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
    // The directory draws different rows, and walking them is the same walk:
    // ArrowDown from the field enters the first one, Home and End reach the
    // ends, ArrowUp from the top returns to the field. Without this the public
    // scope could only be reached with a mouse or with Tab.
    if (!state.forwardID && state.searchScope === 'everywhere') {
      const everywhere = state.everywhereSnapshot;
      if (everywhere && everywhere.phase === 'ready' && everywhereSnapshotCurrent(everywhere)) {
        walkPaletteRows(event, $$('#palette-results .hit'));
      }
      return;
    }
    const world = state.worldSnapshot;
    if (!state.forwardID && state.searchScope === 'public' && world && world.phase === 'ready') {
      // A row with no username is disabled and cannot take focus: walking onto
      // it would leave focus where it was and the next ArrowDown would compute
      // the same target again.
      walkPaletteRows(event, $$('#palette-results .palette-row').filter((row) => !row.disabled));
      return;
    }
    const view = state.searchSnapshot;
    if (!state.forwardID && (!searchSnapshotCurrent(view) || view.phase !== 'ready')) return;
    const hits = $$('#palette-results .hit');
    if (!hits.length) return;
    const field = $('#palette-input');
    const focused = document.activeElement;
    const index = hits.indexOf(focused);
    if (index < 0 && (focused !== field || event.key !== 'ArrowDown')) return;
    let target;
    switch (event.key) {
      case 'ArrowDown': target = Math.min(index + 1, hits.length - 1); break;
      case 'ArrowUp': target = index > 0 ? index - 1 : 'field'; break;
      case 'Home': target = 0; break;
      case 'End': target = hits.length - 1; break;
      default: return;
    }
    event.preventDefault();
    if (target === 'field') { field.focus({ preventScroll: true }); return; }
    const hit = hits[target];
    hit.focus({ preventScroll: true });
    hit.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  $('#btn-settings').addEventListener('click', () => openSettingsAndExtras());
  [['#ghost-online', 'hide_online'], ['#ghost-read', 'hide_read'], ['#ghost-typing', 'hide_typing']].forEach(([sel]) => {
    $(sel).addEventListener('change', saveGhost);
  });
  [['#keep-deleted', 'keep_deleted'], ['#keep-edits', 'keep_edits']].forEach(([sel]) => {
    $(sel).addEventListener('change', saveKeep);
  });
  $('#premium-look').addEventListener('change', savePremium);
  $('#read-time-privacy').addEventListener('change', (e) => {
    const { saved, account } = readTimeSettings;
    $('#read-time-save').disabled = saved === null || account !== signedInAccount() || (e.target.value === 'hide') === saved;
  });
  $('#read-time-save').addEventListener('click', saveReadTimePrivacy);
  $('#sessions-refresh').addEventListener('click', () => { if (!sessionsView.busy) loadAccountSessions(); });
  $('#btn-logout').addEventListener('click', async () => {
    if (draftSignOutPending || !confirm(t("Sign out and clear this profile's cached chats and media on this device? Telegram messages and files you saved separately will not be deleted."))) return;
    draftSignOutPending = true;
    cancelDraftSave();
    cancelServerDraft();
    try {
      const status = await api('/api/auth/logout', { method: 'POST' });
      clearProfileFormats();
      clearStoriesView();
      retireNotifications();
      clearTypingPeers();
      state.status = status;
      closeOverlays();
      state.dialogs = [];
      resetConversation();
      renderLogin(status);
    } catch (err) { toast(t(err.message), true); }
    finally { draftSignOutPending = false; }
  });

  const langSel = $('#lang');
  if (langSel) {
    langSel.value = LANG;
    langSel.addEventListener('change', (e) => {
      try { localStorage.setItem(profileKey('uno-lang'), e.target.value); } catch (err) { /* ignore */ }
      location.reload();
    });
  }

  // Uno Mint is the palette the redesign is read in, so a fresh install starts
  // there. An account that never chose a theme is sitting on the old default, so
  // it follows once; a stored choice is otherwise untouched, and the marker means
  // a person who goes back to the old default stays there.
  const THEME_DEFAULT = 'uno-mint';
  const LEGACY_THEME_DEFAULT = 'telegram-dark';
  const followedDefault = profileKey('uno-theme-followed-default');
  let savedTheme = localStorage.getItem(profileKey('uno-theme'));
  if (!savedTheme) {
    savedTheme = THEME_DEFAULT;
    localStorage.setItem(profileKey('uno-theme'), savedTheme);
  } else if (savedTheme === LEGACY_THEME_DEFAULT && !localStorage.getItem(followedDefault)) {
    savedTheme = THEME_DEFAULT;
    localStorage.setItem(profileKey('uno-theme'), savedTheme);
    localStorage.setItem(followedDefault, '1');
  }
  document.documentElement.dataset.theme = savedTheme;
  $('#theme').value = savedTheme;
  $('#theme').value = savedTheme;
  $('#theme').addEventListener('change', (e) => {
    document.documentElement.dataset.theme = e.target.value;
    localStorage.setItem(profileKey('uno-theme'), e.target.value);
  });

  const streamerMode = $('#streamer-mode');
  // A local look only: the blur is a CSS class on the root element, chosen
  // here and remembered per profile. Off until asked for.
  let streamer = false;
  try { streamer = localStorage.getItem(profileKey('uno-streamer-mode')) === '1'; } catch (e) { /* default off */ }
  streamerMode.checked = streamer;
  document.documentElement.toggleAttribute('data-streamer', streamer);
  streamerMode.addEventListener('change', () => {
    document.documentElement.toggleAttribute('data-streamer', streamerMode.checked);
    hideChatHover();
    renderDialogs();
    try {
      localStorage.setItem(profileKey('uno-streamer-mode'), streamerMode.checked ? '1' : '0');
    } catch (e) { /* keep the choice for this window if storage is unavailable */ }
  });
  const wideMessages = $('#wide-messages');
  // Off until it is asked for: a layout that changes under someone on update
  // reads as a bug, whatever the setting is called.
  let wide = false;
  try { wide = localStorage.getItem(profileKey('uno-wide-messages')) === '1'; } catch (e) { /* default off */ }
  wideMessages.checked = wide;
  document.documentElement.toggleAttribute('data-wide-messages', wide);
  wideMessages.addEventListener('change', () => {
    document.documentElement.toggleAttribute('data-wide-messages', wideMessages.checked);
    try {
      localStorage.setItem(profileKey('uno-wide-messages'), wideMessages.checked ? '1' : '0');
    } catch (e) { /* keep the choice for this window if storage is unavailable */ }
  });
  // Message typography is a local reading choice: a typeface and a size for
  // message bubbles only, remembered per profile. Code keeps its own face.
  // Show peer ID in profile: a local developer aid, off by default. Only the
  // numeric id is shown, never a peer's access hash.
  const showPeerId = $('#show-peer-id');
  let peerIdShown = false;
  try { peerIdShown = localStorage.getItem(profileKey('uno-show-peer-id')) === '1'; } catch (e) { /* default off */ }
  showPeerId.checked = peerIdShown;
  document.documentElement.toggleAttribute('data-show-peer-id', peerIdShown);
  showPeerId.addEventListener('change', () => {
    document.documentElement.toggleAttribute('data-show-peer-id', showPeerId.checked);
    try { localStorage.setItem(profileKey('uno-show-peer-id'), showPeerId.checked ? '1' : '0'); } catch (e) { /* keep for this window */ }
  });
  const messageFont = $('#message-font');
  const messageSize = $('#message-size');
  const messageSizeValue = $('#message-size-value');
  const applyMessageTypography = (font, size) => {
    const root = document.documentElement;
    if (font === 'mono') root.setAttribute('data-message-font', 'mono');
    else root.removeAttribute('data-message-font');
    const px = Math.min(18, Math.max(13, Number(size) || 15));
    if (px === 15) root.style.removeProperty('--message-size');
    else root.style.setProperty('--message-size', px + 'px');
    if (messageSizeValue) messageSizeValue.textContent = String(px);
  };
  let messageFontSaved = 'system', messageSizeSaved = '15';
  try {
    const f = localStorage.getItem(profileKey('uno-message-font'));
    if (f === 'mono') messageFontSaved = f;
    const s = Number(localStorage.getItem(profileKey('uno-message-size')));
    if (Number.isFinite(s) && s >= 13 && s <= 18) messageSizeSaved = String(s);
  } catch (e) { /* defaults */ }
  messageFont.value = messageFontSaved;
  messageSize.value = messageSizeSaved;
  applyMessageTypography(messageFontSaved, messageSizeSaved);
  messageFont.addEventListener('change', () => {
    applyMessageTypography(messageFont.value, messageSize.value);
    try { localStorage.setItem(profileKey('uno-message-font'), messageFont.value); } catch (e) { /* keep for this window */ }
  });
  messageSize.addEventListener('input', () => {
    applyMessageTypography(messageFont.value, messageSize.value);
    try { localStorage.setItem(profileKey('uno-message-size'), messageSize.value); } catch (e) { /* keep for this window */ }
  });
  const narrowSidebar = window.matchMedia('(max-width: 519.98px)');
  const storedSidebarWidth = () => {
    try { return localStorage.getItem(profileKey('uno-sidebar-width')) === 'compact' ? 'compact' : 'expanded'; }
    catch (e) { return 'expanded'; }
  };
  try {
    // The old position setting chose between two shapes, one of which no longer
    // exists; the width is its replacement, so the stale key goes.
    localStorage.removeItem(profileKey('uno-folder-position'));
  } catch (e) { /* nothing to clear */ }
  // Below 520 the window decides the width, not the stored choice: the sidebar
  // renders compact there and the choice is left untouched, so crossing back
  // over the breakpoint puts what the person picked back on screen.
  setSidebarWidth(narrowSidebar.matches ? 'compact' : storedSidebarWidth());
  narrowSidebar.addEventListener('change', (event) => {
    setSidebarWidth(event.matches ? 'compact' : storedSidebarWidth());
  });
  // The way back from a chat at widths where the sidebar is hidden with it.
  $('#chat-back').addEventListener('click', () => {
    $('#app').classList.remove('reading');
    ($('#chatlist [aria-current="true"]') || $('#chatlist [tabindex="0"]') || $('#folders .chip')).focus();
  });
  $('#btn-sidebar-collapse').addEventListener('click', () => {
    const compact = $('#sidebar').dataset.width === 'compact';
    setSidebarWidth(compact ? 'expanded' : 'compact', { remember: true });
    $('#btn-sidebar-collapse').focus({ preventScroll: true });
  });

  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ($('#outgoing-call').open || $('#scheduled').open || $('#alert-modal').open || $('#chat-invite').open || $('#viewer').open || $('#attachment-review').open || $('#update-details').open || $('#settings').open || $('#account-switcher').open) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openSearch();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !$('#app').hidden) {
      e.preventDefault();
      // Search works with no chat open too: it is the app's search, not the
      // chat's, and the window no longer has a browser find bar behind it.
      openSearch(state.active || null);
    }
    // The browser's own accelerators are off in the shell, so what is left is
    // what the app binds here. A window that answers no key would be less
    // responsive than the page it replaced.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      if (e.key === '0') { e.preventDefault(); openSavedMessages(); return; }
      if (e.key === '9') { e.preventDefault(); openArchiveFolder(); return; }
      if (e.key.toLowerCase() === 'w') { e.preventDefault(); closeCurrentChat(); return; }
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      stepChat(e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    if (e.key === 'Escape') {
      if (!$('#overlay').hidden && !state.forwardID) {
        dismissSearch();
        e.preventDefault();
        return;
      }
      if (state.selectMode) {
        const deletes = $('#sel-delete');
        if (!$('#overlay').hidden) {
          closeOverlays();
          $('#sel-bar [data-sel="forward"]').focus();
        } else if (deletes.open) {
          deletes.open = false;
          $('summary', deletes).focus();
        } else {
          stopSelect(true);
        }
        e.preventDefault();
        return;
      }
      if (!$('#emoji-pop').hidden) {
        e.preventDefault();
        closeEmoji(true);
        return;
      }
      if (!$('#sticker-pop').hidden) {
        e.preventDefault();
        closeStickers(true);
        return;
      }
      if (state.editing) cancelEdit();
      closeOverlays();
    }
  });
}

// Nothing in the boot path may wait forever. If the shell or the core does not
// answer, the window says so and offers a retry instead of a logo that spins.
function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function validAccountSnapshot(data) {
  return data && /^[a-f0-9]{32}$/.test(data.scope) &&
    /^(primary|[a-f0-9]{32})$/.test(data.active) && Array.isArray(data.profiles) &&
    data.profiles.some((p) => p?.id === data.active);
}

const signInStates = new Set(['unconfigured', 'need_phone', 'need_code', 'need_password', 'need_signup']);

function renderAccountSwitcher() {
  const list = $('#account-switch-rows');
  const items = (accountView.snapshot?.profiles || []).filter((p) => /^(primary|[a-f0-9]{32})$/.test(p?.id || ''));
  list.replaceChildren(...items.map((profile, i) => {
    const active = profile.id === accountView.snapshot.active;
    const self = active && signedInAccount() && state.status.self;
    const savedName = typeof profile.label === 'string' ? profile.label.trim() : '';
    const name = (self && [self.first_name, self.last_name].filter(Boolean).join(' '))
      || savedName || t('Account') + ' ' + (i + 1);
    const needsSignIn = active && signInStates.has(state.status?.state);
    // An inactive profile's missing cached name doesn't establish its sign-in state.
    const detail = needsSignIn ? t('Finish signing in') : !self && !savedName ? t('No saved name') : '';
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'account-switch-row';
    row.dataset.profile = profile.id;
    if (active) row.setAttribute('aria-current', 'true');
    const icon = document.createElement('span');
    icon.className = 'avatar account-switch-avatar';
    icon.setAttribute('aria-hidden', 'true');
    icon.style.cssText = avatarStyle(profile.id);
    icon.textContent = initials(name);
    if (self) icon.dataset.avatar = 'user:' + self.id;
    const label = document.createElement('span');
    label.className = 'account-switch-label';
    label.dir = 'auto';
    label.textContent = name;
    const details = document.createElement('span');
    details.className = 'account-switch-details';
    details.append(label);
    if (detail) {
      const info = document.createElement('span');
      info.className = 'account-switch-detail';
      info.textContent = detail;
      details.append(info);
    }
    row.append(icon, details);
    if (active) {
      const current = document.createElement('span');
      current.className = 'account-switch-current';
      current.textContent = t('Current');
      row.append(current);
    }
    return row;
  }));
  hydrateAvatars(list);
}

function openAccountSwitcher(origin) {
  if (!accountView.snapshot) {
    if (origin === 'rail') $('#btn-settings').click();
    return;
  }
  const dialog = $('#account-switcher');
  if (dialog.open) return;
  dialog.dataset.origin = origin;
  $('#account-switch-settings').hidden = origin !== 'rail' || !signedInAccount();
  $('#account-switch-saved').hidden = origin !== 'rail' || !savedMessagesKey();
  $('#account-switch-status').textContent = '';
  renderAccountSwitcher();
  dialog.showModal();
  ($('[aria-current="true"]', dialog) || $('#account-switch-add')).focus();
  const scope = accountView.snapshot.scope;
  api('/api/accounts/bootstrap').then((data) => {
    if (!dialog.open || accountView.changing || !validAccountSnapshot(data) || data.scope !== scope) return;
    if (JSON.stringify(data.profiles) === JSON.stringify(accountView.snapshot.profiles)) return;
    const focused = document.activeElement?.dataset.profile;
    accountView.snapshot = data;
    renderAccountSwitcher();
    if (focused) $$('.account-switch-row', dialog).find((button) => button.dataset.profile === focused)?.focus();
  }).catch(() => {}); // A local refresh failure never empties the usable list.
}

function setAccountSwitchBusy(busy) {
  if (busy) {
    hideCompactFolderTip();
    sharedMedia?.close(false);
    if (videoIntent) stopVideoWait(videoIntent);
    if (vaultIndexView) closeVault();
    cancelUnknownChatRefresh();
    closeViewer(false);
    closeScheduled();
  }
  accountView.changing = busy;
  if (busy) {
    ++linkNavigation;
    closeChannelJoin();
    closeChatInvite();
    closeFolderAdd();
    closePeerProfile();
    invalidateSupportView();
  }
  const dialog = $('#account-switcher');
  dialog.setAttribute('aria-busy', String(busy));
  for (const button of $$('button', dialog)) button.disabled = busy;
  if (busy) {
    if (myProfileEdit) clearMyProfile();
    $('#account-switch-status').focus();
  }
}

async function chooseAccount(id) {
  if (!accountView.snapshot || accountView.changing || id === accountView.snapshot.active) return;
  const status = $('#account-switch-status');
  status.textContent = t(id ? 'Switching account…' : 'Preparing a new account…');
  setAccountSwitchBusy(true);
  saveDraft(); // The exact old profile still owns this document and draft.
  for (const media of $$('#chat audio, #chat video')) media.pause();
  try {
    const result = await api('/api/accounts/select', {
      method: 'POST',
      body: JSON.stringify(id ? { id } : { add: true }),
    });
    if (result.reload) {
      // A fresh document drops old HTML, reply targets, in-flight requests,
      // search/results, and avatars. Don't open the old account's deep link.
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      retireNotifications();
      clearTypingPeers();
      location.reload();
      return;
    }
    setAccountSwitchBusy(false);
    $('#account-switcher').close();
  } catch (err) {
    // It is possible for the first request to have completed before the
    // transport failed. Reopen the view rather than automatically repeating it.
    setAccountSwitchBusy(false);
    status.textContent = err.message || t('Could not change accounts.');
  }
}

function bindAccounts() {
  const dialog = $('#account-switcher');
  $('#btn-me').addEventListener('click', () => openAccountSwitcher('rail'));
  $('#login-accounts').addEventListener('click', () => openAccountSwitcher('login'));
  $('#login-accounts').hidden = !accountView.snapshot;
  if (accountView.snapshot) {
    $('#btn-me').setAttribute('aria-haspopup', 'dialog');
    $('#btn-me').setAttribute('aria-label', t('Switch Telegram account'));
  }
  $('#account-switch-close').addEventListener('click', () => dialog.close());
  $('#account-switch-saved').addEventListener('click', () => {
    const key = savedMessagesKey();
    if (!dialog.open || dialog.dataset.origin !== 'rail' || accountView.changing || !key) return;
    saveDraft();
    dialog.close();
    void openPeer(key);
  });
  $('#account-switch-settings').addEventListener('click', () => {
    if (!dialog.open || dialog.dataset.origin !== 'rail' || accountView.changing || !signedInAccount()) return;
    dialog.close();
    // Settings' normal Escape/close path should return to the rail launcher,
    // not a button inside the account switcher that is now hidden.
    $('#btn-me').focus({ preventScroll: true });
    openSettingsAndExtras('settings-tab-account');
  });
  dialog.addEventListener('cancel', (event) => {
    if (accountView.changing) event.preventDefault();
  });
  // Arrow keys walk the account list the way they walk a menu: the rows are
  // buttons in a grid, so Up and Down move between them and Home/End jump to
  // the ends. Tab already reaches the actions below the list.
  $('#account-switch-rows').addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const rows = $$('.account-switch-row', dialog);
    if (!rows.length) return;
    const current = rows.indexOf(document.activeElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : Math.min(current + 1, rows.length - 1);
    else if (event.key === 'ArrowUp') next = current < 0 ? rows.length - 1 : Math.max(current - 1, 0);
    else if (event.key === 'Home') next = 0;
    else next = rows.length - 1;
    event.preventDefault();
    rows[next].focus();
  });
  $('#account-switch-rows').addEventListener('click', (event) => {
    const row = event.target.closest('[data-profile]');
    if (row) chooseAccount(row.dataset.profile);
  });
  $('#account-switch-add').addEventListener('click', () => chooseAccount(null));
}

function setBootStep(text) {
  const el = $('#boot-step');
  if (el) el.textContent = text;
}

function bootFailed(err) {
  $('#boot').hidden = false;
  $('#app').hidden = true;
  $('#login').hidden = true;
  const step = $('#boot-step');
  if (step) step.hidden = true;
  const box = $('#boot-error');
  if (!box) return;
  box.hidden = false;
  $('#boot-error-text').textContent = err && err.message ? err.message : String(err);
}

function showBootSupportUnavailable() {
  const box = $('#boot-diagnostics-text');
  if (!box) return;
  box.hidden = false;
  box.textContent = t('Support report unavailable. No private data was copied.');
}

async function boot() {
  bindTitlebar();
  const retry = $('#boot-retry');
  if (retry) retry.addEventListener('click', () => location.reload());
  const diag = $('#boot-diagnostics');
  if (diag) diag.addEventListener('click', showBootSupportUnavailable);

  // Subscribe before asking anything, so a core that answers a moment late is
  // seen when it does. Boot used to fetch once and give up for good, which made
  // a slow start look like a dead app.
  connectEvents();
  setBootStep(t('Starting the core…'));
  let lastErr = null;
  let bound = false;
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      if (!accountView.negotiated) {
        if (useBridge()) {
          try {
            const data = await withTimeout(api('/api/accounts/bootstrap'), 4000, 'Uno could not read the selected account.');
            if (validAccountSnapshot(data)) accountView.snapshot = data;
            else if (data?.active || data?.scope) throw new Error('Uno received an invalid account profile.');
          } catch (err) {
            if (err.status !== 404) throw err; // An older shell-test core has no account API.
          }
        }
        accountView.negotiated = true;
      }
      if (!bound) {
        LANG = pickLang();
        applyLocale();
        bindLogin();
        bindApp();
        bindChatList();
        bindNotifications();
        $('#btn-mark-all-read').addEventListener('click', () => void markAllReadInTab());
        $('#archive-all').addEventListener('click', () => void archiveAllInView());
        bindFolderMenu();
        bindFolderIconPicker();
        bindChatRowMenu();
  bindMessageMenu();
        bindChatHeaderMenu();
        bindScheduled();
  bindMembers();
  bindJoinRequests();
        bindLinks();
        bindAccounts();
        bindVideoPlayer();
        bound = true;
      }
      state.status = await withTimeout(api('/api/state'), 8000,
        'The Uno core did not answer. It may have failed to start or stopped. Nothing is lost; try again.');
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      setBootStep(attempt < 8
        ? t('Waiting for the core… (try {n})').replace('{n}', String(attempt + 1))
        : t('Starting the core…'));
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (lastErr) {
    toastStartupPending = false;
    startupToast = null;
    bootFailed(lastErr);
    return;
  }
  if (state.status.media_probe) runMediaProbe();
  // The build's protection probe: one ask, over the bridge, for a message that
  // does not exist. What it proves is the round trip - the core writes down the
  // request it served, and a page whose call reached nothing leaves no line.
  if (state.status.protection_probe) void messageProtection({ peer_key: 'channel:1', msg_id: 1 });
  setBootStep(t('Connecting to Telegram…'));
  if (state.status.state === 'ready') {
    setBootStep(t('Loading your chats…'));
    await enterApp();
    // Deep link: #peer=user:123 opens that chat directly.
    const m = /^#peer=(.+)$/.exec(location.hash || '');
    if (m) {
      const key = decodeURIComponent(m[1]);
      if (state.peers[key]) openPeer(key);
    }
  } else {
    renderLogin(state.status);
  }
  toastStartupPending = false;
  const pending = startupToast;
  startupToast = null;
  if (pending && pending.expires >= Date.now()) window.__unoToastActivated(JSON.stringify(pending));
  $('#boot').hidden = true;
}

boot();

// The Appearance preview: two bubbles carrying the same class the chat uses, so
// the theme, the message size and the message font reach it without this
// function knowing anything about them. It is a picture of the settings, and
// the settings panel says so.
function renderAppearancePreview() {
  const body = $('#appearance-preview-body');
  if (!body) return;
  body.innerHTML = `
    <div class="ap-row"><div class="bubble"><strong class="ap-name">${esc(t('Sara'))}</strong><span>${esc(t('This is how your messages look.'))}</span><span class="ap-time">12:30</span></div></div>
    <div class="ap-row ap-out"><div class="bubble out">${esc(t('And this is yours.'))}<span class="ap-time">12:31</span></div></div>`;
}

// The scrollbar's thumb is transparent until something scrolls, so a list at
// rest draws nothing at all. One capture-phase listener on the document sees
// every scroller in the app, including the ones added later, which is the point
// of doing it here rather than per component.
(() => {
  const root = document.documentElement;
  let timer = null;
  document.addEventListener('scroll', () => {
    root.classList.add('scrolling');
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      root.classList.remove('scrolling');
    }, 700);
  }, { capture: true, passive: true });
})();
