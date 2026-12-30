// Package store is Uno's local cache: peers, dialogs, messages and downloaded
// media, in one SQLite file. It is a cache, not the source of truth - Telegram
// is - so anything here can be thrown away and refetched.
package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	_ "modernc.org/sqlite"
)

// Peer kinds.
const (
	KindUser    = "user"
	KindChat    = "chat"
	KindChannel = "channel"

	DeletedAccountTitle = "Deleted Account"
)

// Peer is a user, group or channel Uno knows about.
type Peer struct {
	Key        string `json:"key"`
	Kind       string `json:"kind"`
	ID         int64  `json:"id"`
	AccessHash int64  `json:"access_hash"`
	Title      string `json:"title"`
	Username   string `json:"username"`
	Phone      string `json:"phone,omitempty"`
	PhotoID    int64  `json:"photo_id"`
	PhotoDC    int    `json:"photo_dc"`
	Bot        bool   `json:"bot"`
	Self       bool   `json:"self"`
	Verified   bool   `json:"verified"`
	Deleted    bool   `json:"deleted,omitempty"`
	Contact    *bool  `json:"contact,omitempty"`
	// Group marks a megagroup, which Telegram models as a channel but the
	// interface must list with groups, not with broadcast channels.
	Group bool `json:"group"`
	// JoinRequest marks a channel that only admits people an admin approves, so
	// the interface can say "Request to join" instead of promising a join.
	JoinRequest bool `json:"join_request,omitempty"`
	// Creator marks a group or channel this account owns. Leaving one is not a
	// plain leave: Telegram needs a successor appointed first.
	Creator   bool   `json:"creator,omitempty"`
	Status    string `json:"status"`
	StatusAt  int64  `json:"status_at"`
	UpdatedAt int64  `json:"updated_at"`
	// BroadcastPost is the last full channel snapshot's posting capability.
	// Nil means unknown, not denied. It is a UI hint, not authorization.
	BroadcastPost *bool `json:"broadcast_post,omitempty"`
	// Forum marks a group Telegram runs as a forum: its messages are topics, and
	// the interface draws a topic list instead of one flat history. False when
	// Telegram did not say, which is the ordinary case for a plain group.
	Forum bool `json:"forum,omitempty"`
	// Members is how many people are in a group or subscribed to a channel, as
	// Telegram last said. Zero means it never said, which the header draws as
	// the plain word rather than as "0 members".
	Members int `json:"members,omitempty"`
	// PhotoKnown says this row states the peer's photo state: it carries a
	// photo, or it carries an explicit "no photo" (UserProfilePhotoEmpty).
	// Without it a row that simply did not include the photo cannot be told
	// from a person who removed theirs, and the old avatar stays drawn.
	PhotoKnown bool `json:"-"`
}

// Dialog is one row in the chat list.
type Dialog struct {
	PeerKey        string `json:"peer_key"`
	Pinned         bool   `json:"pinned"`
	Unread         int    `json:"unread"`
	UnreadMark     bool   `json:"unread_mark,omitempty"`
	UnreadMentions int    `json:"unread_mentions,omitempty"`
	MuteUntil      *int64 `json:"mute_until,omitempty"`
	TopMessage     int    `json:"top_message"`
	ReadOutbox     int    `json:"read_outbox"`
	ReadInbox      int    `json:"read_inbox"`
	// ReadProvisional is viewport progress from an unread jump: how far the
	// reader has actually looked, kept separate from the server-confirmed
	// ReadInbox and the manual unread mark. It never changes Unread or
	// UnreadMark; only Telegram's authoritative read update does that.
	ReadProvisional int `json:"read_provisional,omitempty"`
	// PinnedMessage is the message the chat pins above the history, 0 when
	// nothing is pinned. It comes from Telegram's own pin update, so it is
	// cleared only by an explicit unpin rather than by a dialog snapshot that
	// simply did not carry it.
	PinnedMessage int   `json:"pinned_message,omitempty"`
	Folder        int   `json:"folder"`
	OrderTS       int64 `json:"order_ts"`
}

// Message is one cached message.
// ForumTopicMark is the tri-state answer a reply header gives about a message
// being in a forum topic. Unknown is the zero value on purpose: a row that
// predates the column, or a copy that arrived without a header, must not read
// as "no topic".
type ForumTopicMark int

const (
	// ForumTopicUnknown means nothing has told us either way.
	ForumTopicUnknown ForumTopicMark = 0
	// ForumTopicYes means the header carried forum_topic=true.
	ForumTopicYes ForumTopicMark = 1
	// ForumTopicNo means the header carried forum_topic=false.
	ForumTopicNo ForumTopicMark = 2
)

type Message struct {
	PeerKey   string `json:"peer_key"`
	MsgID     int    `json:"msg_id"`
	SenderKey string `json:"sender_key"`
	// A forwarded message still belongs to SenderKey. Keep the original peer, or
	// a name-only attribution, never a copy of another peer's title: a rename or
	// a deleted account must show up on the header instead of a stale name.
	Forwarded     bool   `json:"forwarded,omitempty"`
	ForwardKey    string `json:"forward_key,omitempty"`
	ForwardName   string `json:"forward_name,omitempty"`
	TS            int64  `json:"ts"`
	Text          string `json:"text"`
	MediaKind     string `json:"media_kind"`
	MediaJSON     string `json:"media_json"`
	PhotoRevision string `json:"photo_revision,omitempty"` // Derived from MediaJSON, not stored separately.
	Entities      string `json:"entities"`
	InlineButtons string `json:"inline_buttons,omitempty"`
	Out           bool   `json:"out"`
	ReplyTo       int    `json:"reply_to"`
	// ReplyToTop is the raw thread root Telegram sent as reply_to_top_id: the id
	// of the message that started the thread this one is in.
	//
	// It is not a verified forum topic, and nothing selects a topic from it. The
	// same field carries an ordinary comment thread's root, messageReplyHeader
	// marks a forum topic with its own forum_topic flag, the field is optional,
	// and a row written before this column existed has 0 - which is unknown, not
	// the forum's General topic. A confirmed topic identity is a separate
	// decision with its own known-state.
	ReplyToTop int `json:"reply_to_top,omitempty"`
	// ForumTopic is what this message's reply header said about the message
	// being in a forum topic: yes, no, or unknown.
	//
	// It is tri-state because the two states Telegram can express are not the
	// two states a row can be in. A header that carries forum_topic=false is a
	// message that is not a topic; a row written before this column existed, or
	// one whose copy arrived without a header at all, is unknown - and a boolean
	// defaulting to "no" would silently call every ordinary comment thread a
	// non-topic. Nothing renders unknown as the forum's General topic: a message
	// with an unknown marker gets no topic attribution and no navigation.
	ForumTopic ForumTopicMark `json:"forum_topic,omitempty"`
	// ForumTopicRoot is the thread root that came in the same reply header as
	// ForumTopic. The two are one observation: a marker without its root, or a
	// root from a different copy, is not an answer about which topic a message
	// is in, so they are written together and read together.
	ForumTopicRoot int   `json:"forum_topic_root,omitempty"`
	EditTS         int64 `json:"edit_ts"`
	// Nil means this cached revision predates explicit Telegram edit visibility.
	EditHide *bool `json:"edit_hide,omitempty"`
	// Reactions is the JSON form of the reaction counts on this message.
	Reactions string `json:"reactions,omitempty"`
	// Views is a channel post's view counter as Telegram last reported it and
	// Replies the comment count under the post (MessageReplies.Replies). Zero
	// means Telegram has not reported one yet: a partial copy without the
	// counter cannot erase what an earlier copy knew.
	Views   int `json:"views,omitempty"`
	Replies int `json:"replies,omitempty"`
	// Comments marks the Replies count as a channel post's comments rather
	// than a forum topic's replies. The two counts look identical and mean
	// different things: one opens a discussion group, the other a thread in
	// this chat, and a button that cannot tell them apart opens the wrong
	// thing. False when Telegram did not say.
	Comments bool `json:"comments,omitempty"`
	// Forwards is how many times Telegram has counted this message forwarded,
	// and FwdDate is when the post this one forwards was published - the
	// header's own date, not the date this copy arrived. Both are only shown
	// in the message details, and zero means Telegram has not reported one.
	Forwards int   `json:"forwards,omitempty"`
	FwdDate  int64 `json:"fwd_date,omitempty"`
	// Hidden is this device's own choice about one message: the row is kept,
	// Telegram is never told, and the chat leaves it out until it is shown. It
	// is not a deletion and does not reach any other device.
	Hidden bool `json:"hidden,omitempty"`
	// Deleted marks a message the other side deleted and this app kept. The
	// text and media stay; the interface draws it as deleted.
	Deleted   bool  `json:"deleted,omitempty"`
	DeletedAt int64 `json:"deleted_at,omitempty"`
	// Noforwards is Telegram's content-protection answer for this message:
	// unknown, allowed or protected. The page reads it under this name in every
	// place that decides whether something may leave the app, so it is kept
	// under this name and nowhere else. Once Telegram says protected it stays
	// protected; a later partial copy cannot take it away.
	Noforwards Protection `json:"noforwards"`
	// TTL is the self-destruct timer in seconds that Telegram attached to the
	// media, or 0 for a normal message. A message with a TTL is never kept.
	TTL int `json:"ttl,omitempty"`
	// AutoDelete is the writer's message-level timer marker, separate from
	// ephemeral media TTL. It affects local deletion retention, not rendering.
	AutoDelete bool `json:"-"`
	// EditHistory is every version this message has had, oldest first, as JSON:
	// [{"text":"...","ts":123}, ...]. PrevText and PrevTS below are the newest
	// previous version, kept because the page and the older rows read them; a
	// row written before this column existed has only those two, and its history
	// is derived from them on read rather than migrated in place.
	EditHistory string `json:"edit_history,omitempty"`
	// PrevText and PrevTS hold the version of the text before the last edit,
	// so an edit the server overwrote can still be read.
	PrevText string `json:"prev_text,omitempty"`
	PrevTS   int64  `json:"prev_ts,omitempty"`
}

// Store wraps the SQLite database.
type Store struct {
	db *sql.DB
	// journalMode is how this database writes its journal, read once at open.
	// The connection string asks for WAL, and SQLite can silently refuse -
	// a synced or redirected folder is the usual reason - so the app records
	// what it actually got instead of assuming it got what it asked for.
	journalMode string

	dialogMu        sync.Mutex
	dialogSequence  uint64
	dialogFloor     uint64
	dialogRequests  map[uint64]struct{}
	dialogRevisions map[string]dialogRevision

	refillMu        sync.Mutex
	autoDeleteEpoch uint64
	// removals and droppedGen are the row-scoped half of the refill guard: what
	// was removed for its timer, and the newest generation dropped from the
	// record. Both are guarded by refillMu.
	removals   []autoDeleteRemoval
	droppedGen uint64
	// Active quote reads share refillMu, never a durable deletion tombstone.
	replyReads map[*ReplyRead]struct{}

	// keepMu guards the keep-edits setting. A write asks for it on every message,
	// and reading it from the database there was one extra statement per write -
	// about a fifth of the cost of an upsert. It changes only when somebody
	// changes it, so it is read once and dropped when PutKV writes it.
	keepMu     sync.Mutex
	keepLoaded bool
	keepOn     bool
	// keepReads counts the reads that reached the database. The test that keeps
	// this honest is a number rather than a shape: an upsert path that starts
	// asking the database again shows up here.
	keepReads uint64
}

const schema = `
CREATE TABLE IF NOT EXISTS peers (
  key         TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  id          INTEGER NOT NULL,
  access_hash INTEGER NOT NULL DEFAULT 0,
  title       TEXT NOT NULL DEFAULT '',
  username    TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  photo_id    INTEGER NOT NULL DEFAULT 0,
  photo_dc    INTEGER NOT NULL DEFAULT 0,
  photo_known INTEGER NOT NULL DEFAULT 0,
  bot         INTEGER NOT NULL DEFAULT 0,
  self        INTEGER NOT NULL DEFAULT 0,
  verified    INTEGER NOT NULL DEFAULT 0,
  is_deleted  INTEGER NOT NULL DEFAULT 0,
  is_creator  INTEGER NOT NULL DEFAULT 0,
  broadcast_post INTEGER,
  join_request INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT '',
  status_at   INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dialogs (
  peer_key    TEXT PRIMARY KEY,
  pinned      INTEGER NOT NULL DEFAULT 0,
  unread      INTEGER NOT NULL DEFAULT 0,
  top_message INTEGER NOT NULL DEFAULT 0,
  read_outbox INTEGER NOT NULL DEFAULT 0,
  read_inbox INTEGER NOT NULL DEFAULT 0,
  read_inbox_known INTEGER NOT NULL DEFAULT 0,
  pinned_message INTEGER NOT NULL DEFAULT 0,
  folder      INTEGER NOT NULL DEFAULT 0,
  order_ts    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chat_folders (
  id       INTEGER PRIMARY KEY CHECK(id = 1),
  snapshot BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  peer_key   TEXT NOT NULL,
  msg_id     INTEGER NOT NULL,
  sender_key TEXT NOT NULL DEFAULT '',
  ts         INTEGER NOT NULL DEFAULT 0,
  text       TEXT NOT NULL DEFAULT '',
  media_kind TEXT NOT NULL DEFAULT '',
  media_json TEXT NOT NULL DEFAULT '',
  entities   TEXT NOT NULL DEFAULT '',
  out        INTEGER NOT NULL DEFAULT 0,
  reply_to   INTEGER NOT NULL DEFAULT 0,
  reply_to_top INTEGER NOT NULL DEFAULT 0,
  -- 0 unknown, 1 yes, 2 no: the reply header's own forum_topic flag, kept as a
  -- tri-state because a row without it is not a message that is not a topic.
  forum_topic INTEGER NOT NULL DEFAULT 0,
  -- The root that arrived in the same header as forum_topic, 0 when that header
  -- named none. Written as a pair with the marker so the two cannot drift.
  forum_topic_root INTEGER NOT NULL DEFAULT 0,
  edit_ts    INTEGER NOT NULL DEFAULT 0,
  edit_hide  INTEGER,
  -- Hidden on this device: the row stays, Telegram is never told, and the
  -- interface leaves it out of the chat until it is shown.
  hidden     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (peer_key, msg_id)
);
CREATE INDEX IF NOT EXISTS messages_by_ts ON messages(peer_key, ts DESC);
-- Key-only guard against caching a partial replay of a timed service action.
CREATE TABLE IF NOT EXISTS hidden_timed_services (
  peer_key TEXT NOT NULL,
  msg_id   INTEGER NOT NULL,
  PRIMARY KEY (peer_key, msg_id)
);
-- A delete in a private chat names only message ids, so finding which chat holds
-- one is a lookup on msg_id alone. Without this it is a full table scan on every
-- such delete.
CREATE INDEX IF NOT EXISTS messages_by_id ON messages(msg_id);
CREATE TABLE IF NOT EXISTS media (
  id         TEXT PRIMARY KEY,
  path       TEXT NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  mime       TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS stand_in_removals (
  peer_key TEXT NOT NULL,
  text TEXT NOT NULL,
  ts INTEGER NOT NULL,
  real_id INTEGER NOT NULL DEFAULT 0,
  removed_at INTEGER NOT NULL,
  PRIMARY KEY (peer_key, text, ts, real_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS stand_in_removals_exact ON stand_in_removals (peer_key, real_id) WHERE real_id > 0;
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  text, peer_key UNINDEXED, msg_id UNINDEXED, tokenize='unicode61'
);
CREATE TABLE IF NOT EXISTS downloads (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id   TEXT NOT NULL,
  variant    TEXT NOT NULL DEFAULT '',
  file_id    INTEGER NOT NULL DEFAULT 0,
  peer_key   TEXT NOT NULL DEFAULT '',
  msg_id     INTEGER NOT NULL DEFAULT 0,
  size       INTEGER NOT NULL DEFAULT 0,
  file_name  TEXT NOT NULL DEFAULT '',
  path       TEXT NOT NULL DEFAULT '',
  state      TEXT NOT NULL DEFAULT 'queued',
  priority   INTEGER NOT NULL DEFAULT 0,
  offset     INTEGER NOT NULL DEFAULT 0,
  part_size  INTEGER NOT NULL DEFAULT 0,
  parts_total INTEGER NOT NULL DEFAULT 0,
  parts_done BLOB,
  vault_checkpoint BLOB,
  vault_generation INTEGER NOT NULL DEFAULT 0,
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  retry_at   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(media_id, variant)
);
CREATE INDEX IF NOT EXISTS downloads_queue ON downloads(state, priority DESC, id);
CREATE TABLE IF NOT EXISTS vault_scans (
  peer_key     TEXT PRIMARY KEY,
  watermark_id INTEGER NOT NULL DEFAULT 0,
  scanned_at   INTEGER NOT NULL DEFAULT 0,
  scanned_rows INTEGER NOT NULL DEFAULT 0,
  complete     INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS vault_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  peer_key    TEXT NOT NULL,
  msg_id      INTEGER NOT NULL,
  series_key  TEXT NOT NULL DEFAULT '',
  title       TEXT NOT NULL DEFAULT '',
  year        INTEGER NOT NULL DEFAULT 0,
  season      INTEGER NOT NULL DEFAULT 0,
  episode     INTEGER NOT NULL DEFAULT 0,
  episode_end INTEGER NOT NULL DEFAULT 0,
  quality     TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT '',
  hdr         INTEGER NOT NULL DEFAULT 0,
  size        INTEGER NOT NULL DEFAULT 0,
  label       TEXT NOT NULL DEFAULT '',
  file_id     INTEGER NOT NULL DEFAULT 0,
  confidence  REAL NOT NULL DEFAULT 0,
  parsed_at   INTEGER NOT NULL DEFAULT 0,
  UNIQUE(peer_key, msg_id, quality)
);
CREATE INDEX IF NOT EXISTS vault_items_series ON vault_items(series_key, season, episode);
CREATE TABLE IF NOT EXISTS join_requests (
  account      TEXT NOT NULL,
  channel      TEXT NOT NULL,
  user_key     TEXT NOT NULL,
  user_id      INTEGER NOT NULL DEFAULT 0,
  name         TEXT NOT NULL DEFAULT '',
  username     TEXT NOT NULL DEFAULT '',
  requested_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account, channel, user_key)
);
CREATE TABLE IF NOT EXISTS vault_matches (
  series_key TEXT PRIMARY KEY,
  tmdb_id    INTEGER NOT NULL DEFAULT 0,
  imdb_id    TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL DEFAULT '',
  -- The same title in Arabic, when TMDB knows one. Empty is "not known", never
  -- "there is none": the page shows the title it has rather than a guess.
  local_title TEXT NOT NULL DEFAULT '',
  -- 'tv' or 'movie', as the person confirmed it. TMDb numbers a film and a
  -- series in the same space, so the number alone cannot say which title an
  -- Arabic name belongs to.
  media_kind TEXT NOT NULL DEFAULT '',
  year       INTEGER NOT NULL DEFAULT 0,
  confirmed  INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
-- Remember replaced/deleted slots, including slots only captured for review.
-- An unchanged rescan does not write a generation row.
CREATE TABLE IF NOT EXISTS vault_duplicate_slot_generation (
  peer_key   TEXT NOT NULL,
  msg_id     INTEGER NOT NULL,
  quality    TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(typeof(generation) = 'integer' AND generation > 0),
  PRIMARY KEY (peer_key, msg_id, quality)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS vault_duplicate_slot_replaced
AFTER UPDATE OF peer_key, msg_id, quality, file_id, size ON vault_items
WHEN OLD.peer_key IS NOT NEW.peer_key OR OLD.msg_id IS NOT NEW.msg_id
  OR OLD.quality IS NOT NEW.quality OR OLD.file_id IS NOT NEW.file_id OR OLD.size IS NOT NEW.size
BEGIN
  INSERT INTO vault_duplicate_slot_generation(peer_key, msg_id, quality, generation)
  VALUES (OLD.peer_key, OLD.msg_id, OLD.quality, 1)
  ON CONFLICT(peer_key, msg_id, quality) DO UPDATE SET generation = generation + 1;
END;
CREATE TRIGGER IF NOT EXISTS vault_duplicate_slot_deleted
AFTER DELETE ON vault_items
BEGIN
  INSERT INTO vault_duplicate_slot_generation(peer_key, msg_id, quality, generation)
  VALUES (OLD.peer_key, OLD.msg_id, OLD.quality, 1)
  ON CONFLICT(peer_key, msg_id, quality) DO UPDATE SET generation = generation + 1;
END;
CREATE VIEW IF NOT EXISTS vault_duplicate_current_sources AS
SELECT v.peer_key, v.msg_id, v.quality, v.file_id, v.size, COALESCE(g.generation, 0) AS generation
FROM vault_items v LEFT JOIN vault_duplicate_slot_generation g USING(peer_key, msg_id, quality);
CREATE TABLE IF NOT EXISTS vault_duplicate_verified (
  peer_key    TEXT NOT NULL,
  msg_id      INTEGER NOT NULL CHECK(msg_id > 0),
  quality     TEXT NOT NULL,
  file_id     INTEGER NOT NULL CHECK(file_id > 0),
  size        INTEGER NOT NULL CHECK(size > 0),
  generation  INTEGER NOT NULL CHECK(generation >= 0),
  provider    TEXT NOT NULL CHECK(provider = 'tmdb'),
  media_kind  TEXT NOT NULL CHECK(media_kind IN ('movie', 'tv')),
  provider_id INTEGER NOT NULL CHECK(provider_id > 0),
  PRIMARY KEY (peer_key, msg_id, quality, file_id, size, generation)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS vault_duplicate_verified_identity ON vault_duplicate_verified(provider, media_kind, provider_id, peer_key, msg_id, quality, file_id, size, generation);
CREATE TABLE IF NOT EXISTS vault_duplicate_groups (
  id INTEGER PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS vault_duplicate_members (
  peer_key TEXT NOT NULL,
  msg_id   INTEGER NOT NULL CHECK(msg_id > 0),
  quality  TEXT NOT NULL,
  file_id  INTEGER NOT NULL CHECK(file_id > 0),
  size     INTEGER NOT NULL CHECK(size > 0),
  generation INTEGER NOT NULL CHECK(generation >= 0),
  group_id INTEGER NOT NULL REFERENCES vault_duplicate_groups(id),
  PRIMARY KEY (peer_key, msg_id, quality, file_id, size, generation)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS vault_duplicate_members_group ON vault_duplicate_members(group_id, peer_key, msg_id, quality, file_id, size, generation);
-- A subtitle file posted beside an episode. It is not a quality of the video: it
-- is a separate document that belongs to one episode, and the Vault counts it so
-- a person can see which episodes have one before downloading a season.
CREATE TABLE IF NOT EXISTS vault_subtitles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  peer_key    TEXT NOT NULL,
  msg_id      INTEGER NOT NULL,
  series_key  TEXT NOT NULL DEFAULT '',
  title       TEXT NOT NULL DEFAULT '',
  season      INTEGER NOT NULL DEFAULT 0,
  episode     INTEGER NOT NULL DEFAULT 0,
  episode_end INTEGER NOT NULL DEFAULT 0,
  language    TEXT NOT NULL DEFAULT '',
  name        TEXT NOT NULL DEFAULT '',
  size        INTEGER NOT NULL DEFAULT 0,
  file_id     INTEGER NOT NULL DEFAULT 0,
  parsed_at   INTEGER NOT NULL DEFAULT 0,
  UNIQUE(peer_key, msg_id)
);
CREATE INDEX IF NOT EXISTS vault_subtitles_episode ON vault_subtitles(peer_key, series_key, season, episode);
CREATE TABLE IF NOT EXISTS playback_positions (
  peer_key   TEXT NOT NULL,
  msg_id     INTEGER NOT NULL CHECK(msg_id > 0),
  position   REAL NOT NULL CHECK(position >= 0),
  duration   REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (peer_key, msg_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS playback_positions_recent ON playback_positions(updated_at);
`

// legacyGroupPostKey records that the one-time group posting reset has run.
const legacyGroupPostKey = "peers.broadcast_post.group_legacy"

// clearLegacyGroupPostDenial forgets a denial that was never verified.
//
// The posting answer used to be computed as c.Broadcast && !c.Left && (...),
// which is false for every megagroup, so a group row's false said nothing about
// whether the account could post there. Reading it as a denial would take the
// composer away from a group the account can write in, before any fresh channel
// object arrives to answer for itself. Clearing it once leaves those rows
// unknown, which draws the composer.
func clearLegacyGroupPostDenial(db *sql.DB) error {
	var done int
	if err := db.QueryRow(`SELECT COUNT(*) FROM kv WHERE k = ?`, legacyGroupPostKey).Scan(&done); err != nil {
		return err
	}
	if done > 0 {
		return nil
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE peers SET broadcast_post = NULL WHERE is_group = 1 AND broadcast_post = 0`); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT INTO kv (k, v) VALUES (?, '1') ON CONFLICT(k) DO UPDATE SET v = excluded.v`, legacyGroupPostKey); err != nil {
		return err
	}
	return tx.Commit()
}

// Open creates or opens the database at path.
func Open(path string) (*Store, error) {
	dsn := "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open store: %w", err)
	}
	db.SetMaxOpenConns(4)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate store: %w", err)
	}
	for _, column := range []struct{ table, name, decl string }{
		{"peers", "is_contact", "INTEGER"},
		{"peers", "is_deleted", "INTEGER NOT NULL DEFAULT 0"},
		{"peers", "join_request", "INTEGER NOT NULL DEFAULT 0"},
		{"peers", "broadcast_post", "INTEGER"},
		{"peers", "members", "INTEGER NOT NULL DEFAULT 0"},
		{"peers", "photo_known", "INTEGER NOT NULL DEFAULT 0"},
		{"dialogs", "unread_mark", "INTEGER NOT NULL DEFAULT 0"},
		{"dialogs", "read_inbox_known", "INTEGER NOT NULL DEFAULT 0"},
		{"dialogs", "unread_mentions", "INTEGER NOT NULL DEFAULT 0"},
		{"dialogs", "mute_until", "INTEGER"},
		{"downloads", "vault_checkpoint", "BLOB"},
		{"downloads", "vault_generation", "INTEGER NOT NULL DEFAULT 0"},
	} {
		if err := ensureColumn(db, column.table, column.name, column.decl); err != nil {
			db.Close()
			return nil, err
		}
	}
	if err := ensureColumn(db, "peers", "is_creator", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "peers", "forum", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "peers", "is_group", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	// A peer row from a build that added the count without a default carries
	// NULL there, and the reader scans it as a number: no count is zero.
	if _, err := db.Exec(`UPDATE peers SET members = 0 WHERE members IS NULL`); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate store: %w", err)
	}
	// Once the column is there, forget the denial that was never verified.
	if err := clearLegacyGroupPostDenial(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate store: %w", err)
	}
	if err := ensureColumn(db, "messages", "forwarded", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	for _, column := range []string{"forward_key", "forward_name"} {
		if err := ensureColumn(db, "messages", column, "TEXT NOT NULL DEFAULT ''"); err != nil {
			db.Close()
			return nil, err
		}
	}
	if err := ensureColumn(db, "peers", "status", "TEXT NOT NULL DEFAULT ''"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "peers", "status_at", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "dialogs", "read_outbox", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "edit_hide", "INTEGER"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "reactions", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return nil, err
	}
	if err := ensureColumn(db, "dialogs", "read_inbox", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "dialogs", "read_provisional", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "dialogs", "pinned_message", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "deleted", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "deleted_at", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "ttl", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "noforwards", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "reply_to_top", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "forum_topic", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "forum_topic_root", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "vault_matches", "media_kind", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return nil, err
	}
	if err := ensureColumn(db, "vault_matches", "local_title", "TEXT NOT NULL DEFAULT ''"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "auto_delete", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "prev_text", "TEXT NOT NULL DEFAULT ''"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "edit_history", "TEXT NOT NULL DEFAULT ''"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "prev_ts", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "entities", "TEXT NOT NULL DEFAULT ''"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "inline_buttons", "TEXT NOT NULL DEFAULT ''"); err != nil {
		db.Close()
		return nil, err
	}
	if err := ensureColumn(db, "messages", "hidden", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	// HiddenCount is requested on every history page, including channels with
	// no hidden rows. A sparse covering index keeps that count proportional
	// to the hidden rows instead of walking the whole peer. Create it only
	// after the column exists on older caches.
	if _, err := db.Exec(`CREATE INDEX IF NOT EXISTS messages_hidden_by_peer ON messages(peer_key) WHERE hidden = 1`); err != nil {
		db.Close()
		return nil, fmt.Errorf("index hidden messages: %w", err)
	}
	for _, column := range []string{"views", "replies", "forwards", "fwd_date"} {
		if err := ensureColumn(db, "messages", column, "INTEGER NOT NULL DEFAULT 0"); err != nil {
			db.Close()
			return nil, err
		}
	}
	// A flag rather than a count, so it defaults to "Telegram did not say" and
	// an older cache reads as a post whose comments are unknown.
	if err := ensureColumn(db, "messages", "comments", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		db.Close()
		return nil, err
	}
	st := &Store{db: db, journalMode: readJournalMode(db)}
	if err := st.foldSearchIndex(); err != nil {
		db.Close()
		return nil, err
	}
	return st, nil
}

// JournalMode is how this database writes its journal, as SQLite reports it:
// "wal", "rollback" (delete, truncate or persist), "off", "memory", "other" for
// a mode this build does not know, or "unknown" when it could not be read.
//
// The app asks for WAL in the connection string and SQLite can refuse - a
// synced or redirected folder, a pragma that fails on the connection that
// creates the file - so the mode is recorded rather than assumed. Only the
// rollback family carries the consequence the report describes: a write waits
// behind an open reader and fails when the busy timeout runs out.
func (s *Store) JournalMode() string { return s.journalMode }

func readJournalMode(db *sql.DB) string {
	var mode string
	if err := db.QueryRow(`PRAGMA journal_mode`).Scan(&mode); err != nil {
		return "unknown"
	}
	return journalModeName(mode)
}

// journalModeName maps what SQLite reports onto a closed set. Anything this
// build does not recognise is "other", never folded into a mode that carries a
// consequence it may not have.
func journalModeName(mode string) string {
	switch strings.ToLower(mode) {
	case "wal":
		return "wal"
	case "delete", "truncate", "persist":
		return "rollback"
	case "off":
		return "off"
	case "memory":
		return "memory"
	case "":
		return "unknown"
	}
	return "other"
}

// searchFoldVersion is the fold the search index was built with. A cache written
// before the index was folded holds raw text in messages_fts, where the article
// and the hamza decide whether a search finds anything, so that index is rebuilt
// once - otherwise the fix would only help messages that arrive after the
// upgrade, and the ones already on disk are the ones someone is searching.
const searchFoldVersion = "1"

// reindexBatch is how many messages the rebuild reads at a time. The whole
// corpus is never held: a cache is the one thing here that can be large, and
// opening it must not cost memory proportional to it.
const reindexBatch = 2000

// foldSearchIndex rewrites the search index in the folded form, once per fold
// version. The marker is a row in kv, so a cache that already matches is not
// touched again on every start, and a later change to the fold is a version bump
// rather than a guess.
//
// The rebuild reads one batch of messages at a time and writes it before reading
// the next, so its memory is one batch and not the corpus. It is one
// transaction, so a failure halfway leaves the previous index in place rather
// than a half-built one.
func (s *Store) foldSearchIndex() error {
	var version string
	err := s.db.QueryRow(`SELECT v FROM kv WHERE k = 'search_fold'`).Scan(&version)
	if err == nil && version == searchFoldVersion {
		return nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("read the search fold version: %w", err)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("reindex the search: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM messages_fts`); err != nil {
		return fmt.Errorf("clear the search index: %w", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO messages_fts (text, peer_key, msg_id) VALUES (?, ?, ?)`)
	if err != nil {
		return fmt.Errorf("prepare the search index: %w", err)
	}
	defer stmt.Close()
	type message struct {
		peerKey string
		msgID   int64
		text    string
	}
	// Keyset paging on the primary key: no OFFSET, so a batch costs the same at
	// the end of the corpus as at the start, and the page cannot skip a row when
	// one is written underneath it.
	lastPeer, lastID := "", int64(0)
	for {
		rows, err := tx.Query(`SELECT peer_key, msg_id, text FROM messages
WHERE TRIM(text) <> '' AND (peer_key, msg_id) > (?, ?)
ORDER BY peer_key, msg_id LIMIT ?`, lastPeer, lastID, reindexBatch)
		if err != nil {
			return fmt.Errorf("read the messages to reindex: %w", err)
		}
		batch := make([]message, 0, reindexBatch)
		for rows.Next() {
			var row message
			if err := rows.Scan(&row.peerKey, &row.msgID, &row.text); err != nil {
				rows.Close()
				return fmt.Errorf("read a message to reindex: %w", err)
			}
			batch = append(batch, row)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return fmt.Errorf("read the messages to reindex: %w", err)
		}
		if len(batch) == 0 {
			break
		}
		for _, row := range batch {
			if _, err := stmt.Exec(foldSearchText(row.text), row.peerKey, row.msgID); err != nil {
				return fmt.Errorf("reindex message %d: %w", row.msgID, err)
			}
		}
		last := batch[len(batch)-1]
		lastPeer, lastID = last.peerKey, last.msgID
	}
	if _, err := tx.Exec(`INSERT INTO kv (k, v) VALUES ('search_fold', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, searchFoldVersion); err != nil {
		return fmt.Errorf("record the search fold version: %w", err)
	}
	return tx.Commit()
}

// Close releases the database.
func (s *Store) Close() error { return s.db.Close() }

// EnsureUserPlaceholder makes an empty Telegram user addressable without
// overwriting a full cached identity or an authoritative deletion.
func (s *Store) EnsureUserPlaceholder(id int64) error {
	if id <= 0 {
		return fmt.Errorf("invalid user placeholder ID")
	}
	_, err := s.db.Exec(`
INSERT INTO peers (key, kind, id, title, updated_at)
VALUES (?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
		fmt.Sprintf("user:%d", id), KindUser, id, fmt.Sprintf("User %d", id), time.Now().Unix())
	return err
}

// UpsertPeer inserts or updates a peer, keeping the freshest title.
func (s *Store) UpsertPeer(p Peer) error {
	_, err := s.upsertPeer(p)
	return err
}

// MarkUserDeleted returns whether a positive Telegram deletion changed the
// cache. A partial or older response cannot restore the identity for this ID.
func (s *Store) MarkUserDeleted(p Peer) (bool, error) {
	if p.Kind != KindUser || !p.Deleted {
		return false, fmt.Errorf("mark user deleted: expected a confirmed deleted user")
	}
	return s.upsertPeer(p)
}

func (s *Store) upsertPeer(p Peer) (bool, error) {
	if p.Key == "" {
		return false, fmt.Errorf("upsert peer: empty key")
	}
	if p.Deleted {
		if p.Kind != KindUser {
			return false, fmt.Errorf("upsert peer: only a user can be marked deleted")
		}
		// Keep the peer key and access hash for this account's history, not
		// the name, phone, photo, contact or presence of the former identity.
		p = Peer{Key: p.Key, Kind: p.Kind, ID: p.ID, AccessHash: p.AccessHash, Title: DeletedAccountTitle, Deleted: true}
	}
	p.UpdatedAt = time.Now().Unix()
	res, err := s.db.Exec(`
INSERT INTO peers (key, kind, id, access_hash, title, username, phone, photo_id, photo_dc, photo_known, bot, self, verified, updated_at, is_group, is_contact, is_deleted, is_creator, join_request, broadcast_post, forum, members)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(key) DO UPDATE SET
  access_hash = CASE WHEN excluded.access_hash != 0 THEN excluded.access_hash ELSE peers.access_hash END,
  title       = CASE WHEN excluded.title != '' THEN excluded.title ELSE peers.title END,
  username    = CASE WHEN excluded.is_deleted = 1 THEN '' WHEN excluded.username != '' THEN excluded.username ELSE peers.username END,
  phone       = CASE WHEN excluded.is_deleted = 1 THEN '' WHEN excluded.phone != '' THEN excluded.phone ELSE peers.phone END,
  -- A photo is replaced only by a row that states the photo state: one that
  -- carries a photo, or one that says there is none. Telegram sends UserEmpty
  -- and ChannelForbidden objects, which have no photo field at all, for people
  -- and channels it is only naming; taking their zero would wipe an avatar that
  -- is still correct. A person who removes their photo arrives as
  -- UserProfilePhotoEmpty, which sets photo_known, so the avatar goes with it.
  photo_id    = CASE WHEN excluded.is_deleted = 1 THEN 0 WHEN excluded.photo_known = 1 THEN excluded.photo_id WHEN excluded.photo_id != 0 THEN excluded.photo_id ELSE peers.photo_id END,
  photo_dc    = CASE WHEN excluded.is_deleted = 1 THEN 0 WHEN excluded.photo_known = 1 THEN excluded.photo_dc WHEN excluded.photo_id != 0 THEN excluded.photo_dc ELSE peers.photo_dc END,
  photo_known = CASE WHEN excluded.photo_known = 1 THEN 1 ELSE peers.photo_known END,
  bot         = excluded.bot,
  self        = excluded.self,
  verified    = excluded.verified,
  is_group    = excluded.is_group,
  is_contact  = CASE WHEN excluded.is_deleted = 1 THEN NULL ELSE COALESCE(excluded.is_contact, peers.is_contact) END,
  status      = CASE WHEN excluded.is_deleted = 1 THEN '' ELSE peers.status END,
  status_at   = CASE WHEN excluded.is_deleted = 1 THEN 0 ELSE peers.status_at END,
  is_deleted  = excluded.is_deleted,
  is_creator  = excluded.is_creator,
  join_request = excluded.join_request,
  broadcast_post = COALESCE(excluded.broadcast_post, peers.broadcast_post),
  forum       = excluded.forum,
  -- A count of zero is Telegram not saying, not a group of nobody: it must not
  -- clear a count already known.
  members     = CASE WHEN excluded.members > 0 THEN excluded.members ELSE peers.members END,
  updated_at  = excluded.updated_at
WHERE peers.is_deleted = 0`,
		p.Key, p.Kind, p.ID, p.AccessHash, p.Title, p.Username, p.Phone,
		p.PhotoID, p.PhotoDC, boolInt(p.PhotoKnown), boolInt(p.Bot), boolInt(p.Self), boolInt(p.Verified), p.UpdatedAt, boolInt(p.Group), p.Contact, boolInt(p.Deleted), boolInt(p.Creator), boolInt(p.JoinRequest), p.BroadcastPost, boolInt(p.Forum), p.Members)
	if err != nil {
		return false, err
	}
	rows, err := res.RowsAffected()
	return rows > 0, err
}

// GetPeer looks up one peer by key.
// SetPeerMembers records a count a live profile just reported. The header reads
// it from the peer row, so a chat opened before Telegram said how many people
// are in it picks the number up the next time it is drawn.
//
// The count arrives as the pointer Telegram's own profile carries, because a nil
// is Telegram not saying and not a chat of nobody: it must never clear a count
// already known. Taking the pointer here rather than an int means the caller has
// no dereference to get wrong, and no way to turn "did not say" into zero.
func (s *Store) SetPeerMembers(key string, count *int) error {
	if key == "" || count == nil || *count <= 0 {
		return nil
	}
	_, err := s.db.Exec(`UPDATE peers SET members = ? WHERE key = ? AND is_deleted = 0`, *count, key)
	return err
}

func (s *Store) GetPeer(key string) (Peer, error) {
	return scanPeer(s.db.QueryRow(`SELECT `+peerColumns+` FROM peers WHERE key = ?`, key))
}

const peerColumns = "key, kind, id, access_hash, title, username, phone, photo_id, photo_dc, bot, self, verified, updated_at, status, status_at, is_group, is_contact, is_deleted, is_creator, join_request, broadcast_post, forum, members"

func scanPeer(row interface{ Scan(...any) error }) (Peer, error) {
	var p Peer
	var bot, self, verified, group, deleted, creator, joinRequest, forum int
	if err := row.Scan(&p.Key, &p.Kind, &p.ID, &p.AccessHash, &p.Title, &p.Username, &p.Phone, &p.PhotoID, &p.PhotoDC,
		&bot, &self, &verified, &p.UpdatedAt, &p.Status, &p.StatusAt, &group, &p.Contact, &deleted, &creator, &joinRequest, &p.BroadcastPost, &forum, &p.Members); err != nil {
		return Peer{}, err
	}
	p.Bot, p.Self, p.Verified, p.Group, p.Deleted = bot == 1, self == 1, verified == 1, group == 1, deleted == 1
	p.Creator, p.JoinRequest, p.Forum = creator == 1, joinRequest == 1, forum == 1
	return p, nil
}

// Peers returns every cached peer.
func (s *Store) Peers() ([]Peer, error) {
	rows, err := s.db.Query(`SELECT ` + peerColumns + ` FROM peers`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Peer
	for rows.Next() {
		p, err := scanPeer(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// UpsertDialog stores a chat-list row.
func (s *Store) UpsertDialog(d Dialog) error {
	defer s.dialogMutation(d.PeerKey)()
	return s.upsertDialog(d, false)
}

func (s *Store) upsertDialog(d Dialog, fresh bool) error {
	_, err := s.db.Exec(`
INSERT INTO dialogs (peer_key, pinned, unread, top_message, folder, order_ts, read_outbox, read_inbox, unread_mark, unread_mentions, mute_until, pinned_message, read_inbox_known)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
ON CONFLICT(peer_key) DO UPDATE SET
  pinned = excluded.pinned,
  -- A page fetched before a message arrived must not reset the badge to the
  -- count it saw: the message is still unread. A snapshot at or past the
  -- newest message we hold is authoritative and may lower the count, which is
  -- how a read on another device reaches this cache. An older one may only
  -- raise it.
  -- A page whose read cursor is behind ours and whose top is at or below our
  -- read cursor knows nothing we have not read: it was fetched before the read
  -- and before the newest message, so the count it carried is the one the read
  -- cleared. Taking it would put the badge back on a chat he had just read,
  -- which is the report this came from. Every other page keeps the rule below.
  unread = CASE WHEN ? = 1 AND (excluded.read_inbox > dialogs.read_inbox OR
                    (excluded.read_inbox = dialogs.read_inbox AND excluded.top_message >= dialogs.top_message)) THEN excluded.unread
                WHEN excluded.read_inbox < dialogs.read_inbox
                 AND excluded.top_message <= dialogs.read_inbox
                THEN dialogs.unread
                WHEN excluded.top_message = 0 OR excluded.top_message < dialogs.top_message
                THEN MAX(dialogs.unread, excluded.unread)
                ELSE excluded.unread END,
  unread_mark = excluded.unread_mark,
  unread_mentions = CASE WHEN ? = 1 AND (excluded.read_inbox > dialogs.read_inbox OR
                    (excluded.read_inbox = dialogs.read_inbox AND excluded.top_message >= dialogs.top_message)) THEN excluded.unread_mentions
                 WHEN excluded.read_inbox < dialogs.read_inbox
                 AND excluded.top_message <= dialogs.read_inbox
                THEN dialogs.unread_mentions
                WHEN excluded.top_message = 0 OR excluded.top_message < dialogs.top_message
                THEN MAX(dialogs.unread_mentions, excluded.unread_mentions)
                ELSE excluded.unread_mentions END,
  mute_until = excluded.mute_until,
  -- Even a request sent after the last local mutation may return an older
  -- server page. Without an advancing receipt, do not let a lower top rewind
  -- the very comparison that will classify the next page.
  top_message = CASE WHEN ? = 1 AND excluded.read_inbox <= dialogs.read_inbox
                       AND excluded.top_message < dialogs.top_message THEN dialogs.top_message
                     WHEN excluded.top_message != 0 THEN excluded.top_message ELSE dialogs.top_message END,
  folder = excluded.folder,
  order_ts = CASE WHEN ? = 1 AND excluded.read_inbox <= dialogs.read_inbox
                   AND excluded.top_message < dialogs.top_message THEN dialogs.order_ts
                  WHEN excluded.order_ts != 0 THEN excluded.order_ts ELSE dialogs.order_ts END,
  read_outbox = MAX(dialogs.read_outbox, excluded.read_outbox),
  read_inbox = MAX(dialogs.read_inbox, excluded.read_inbox),
  read_inbox_known = 1,
  -- A dialog snapshot that never carried a pinned message must not clear one
  -- Telegram has already told us about. Unpinning goes through
  -- SetDialogPinnedMessage, which writes the 0 deliberately.
  pinned_message = CASE WHEN excluded.pinned_message != 0 THEN excluded.pinned_message ELSE dialogs.pinned_message END`,
		d.PeerKey, boolInt(d.Pinned), d.Unread, d.TopMessage, d.Folder, d.OrderTS, d.ReadOutbox, d.ReadInbox, boolInt(d.UnreadMark), d.UnreadMentions, d.MuteUntil, d.PinnedMessage, boolInt(fresh), boolInt(fresh), boolInt(fresh), boolInt(fresh))
	return err
}

// Dialogs returns chat-list rows newest first.
func (s *Store) Dialogs() ([]Dialog, error) {
	rows, err := s.db.Query(`SELECT peer_key, pinned, unread, top_message, folder, order_ts, read_outbox, read_inbox, read_provisional, unread_mark, unread_mentions, mute_until, pinned_message FROM dialogs ORDER BY pinned DESC, order_ts DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Dialog
	for rows.Next() {
		var d Dialog
		var pinned, unreadMark int
		if err := rows.Scan(&d.PeerKey, &pinned, &d.Unread, &d.TopMessage, &d.Folder, &d.OrderTS, &d.ReadOutbox, &d.ReadInbox, &d.ReadProvisional, &unreadMark, &d.UnreadMentions, &d.MuteUntil, &d.PinnedMessage); err != nil {
			return nil, err
		}
		d.Pinned, d.UnreadMark = pinned == 1, unreadMark == 1
		out = append(out, d)
	}
	return out, rows.Err()
}

// UpsertMessage stores one cached message and indexes the same text atomically.
// An older history or dialog snapshot may still carry fresh reaction counts,
// but it cannot undo an edit to the text, entities, media or keyboard. Telegram
// supplies edits in seconds; an equal timestamp is not evidence of staleness.
func (s *Store) UpsertMessage(m Message) error {
	_, err := s.UpsertMessageWithRemoval(m)
	return err
}

// UpsertMessageWithRemoval tells event publishers when the edit's new TTL
// proof removed an already-kept row instead of storing an updated message.
func (s *Store) UpsertMessageWithRemoval(m Message) (removed bool, err error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	return s.upsertMessage(m)
}

// upsertMessage is only called while refillMu is held.
// priorRow is what the row held before this write, read once so the decisions
// that depend on it are made in Go rather than re-derived per row by SQL.
type priorRow struct {
	media, text, history, prevText            string
	editTS, prevTS                            int64
	ttl                                       int
	deleted, autoDelete, noforwards, editHide int
}

func boolPtr(v bool) *bool { return &v }

func (s *Store) upsertMessage(m Message) (removed bool, err error) {
	if m.MediaKind == "service" && m.Text == "" {
		change, err := s.insertServiceMessage(m)
		return change == ServiceHidden, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	// One read of the row this write is about to replace, before it replaces it.
	// Two questions come out of it: whether the incoming copy may replace the
	// media (a message never goes backwards once it has media, because a copy
	// that carries less hands the upsert an empty field), and whether this write
	// replaces the wording, which is what decides the version list.
	//
	// The second question used to be three CASE expressions inside the statement,
	// re-evaluated on every write, and measured at about a third of the cost of an
	// upsert. A single indexed read answers it once, and the answer is the same
	// one the statement's own field rules give.
	var prior priorRow
	hasPrior := true
	switch err := tx.QueryRow(`SELECT media_json, text, edit_ts, ttl, deleted, auto_delete, noforwards, COALESCE(edit_hide, 0), edit_history, prev_text, prev_ts
FROM messages WHERE peer_key = ? AND msg_id = ?`, m.PeerKey, m.MsgID).Scan(
		&prior.media, &prior.text, &prior.editTS, &prior.ttl, &prior.deleted, &prior.autoDelete,
		&prior.noforwards, &prior.editHide, &prior.history, &prior.prevText, &prior.prevTS); {
	case errors.Is(err, sql.ErrNoRows):
		// Nothing stored yet: this write is the first copy.
		hasPrior = false
	case err != nil:
		return false, err
	}
	if m.MediaJSON != "" && hasPrior && !mediaMayReplace(prior.media, m.MediaJSON) {
		m.MediaKind, m.MediaJSON = "", ""
	}
	// The wording this write leaves on the row, by the rule the statement applies
	// to every other field: a stale copy loses, a partial copy of the same
	// revision keeps what the row knows, and a real edit wins.
	replacing := m.Text
	if hasPrior && (m.EditTS < prior.editTS || (m.EditTS == prior.editTS && m.Text == "")) {
		replacing = prior.text
	}
	deletedFlag, autoDeleteFlag := m.Deleted, m.AutoDelete
	appendedHistory := false
	if hasPrior {
		deletedFlag = deletedFlag || prior.deleted == 1
		autoDeleteFlag = autoDeleteFlag || prior.autoDelete == 1
		// The version list is only kept for a message that is still the reader's
		// to keep, decided here from the flags this write leaves behind: a timed,
		// deleted, protected or auto-deleting message keeps no older wording, and
		// neither does one whose edit the server chose not to announce.
		noforwards := m.Noforwards
		if Protection(prior.noforwards) > noforwards {
			noforwards = Protection(prior.noforwards)
		}
		ttl := m.TTL
		if ttl == 0 {
			ttl = prior.ttl
		}
		var editHide *bool
		switch {
		case m.EditTS < prior.editTS:
			editHide = boolPtr(prior.editHide == 1)
		case m.EditTS > prior.editTS:
			editHide = m.EditHide
		case prior.editHide == 1:
			editHide = boolPtr(true)
		case m.EditHide != nil:
			editHide = m.EditHide
		default:
			editHide = boolPtr(false)
		}
		became := Message{Deleted: deletedFlag, TTL: ttl, Noforwards: noforwards,
			AutoDelete: autoDeleteFlag, EditHide: editHide}
		switch {
		case !s.MayKeepVersion(became):
			m.EditHistory, m.PrevText, m.PrevTS = "", "", 0
		case prior.text != "" && replacing != prior.text:
			// The same helper the statement used to call through a registered
			// SQLite function, once per row: it repairs a legacy row's list from
			// the one version it still carries, appends the wording this write
			// replaces, and holds the list to its bound.
			encoded, jerr := appendEditHistory(prior.history, prior.prevText, prior.prevTS, prior.text, prior.editTS)
			if jerr != nil {
				return false, jerr
			}
			m.EditHistory, m.PrevText, m.PrevTS = encoded, prior.text, prior.editTS
			appendedHistory = true
		case m.EditHistory != "":
			// A copy that carries its own list replaces the stored one.
		default:
			m.EditHistory, m.PrevText, m.PrevTS = prior.history, prior.prevText, prior.prevTS
		}
	} else if (m.EditHistory != "" || m.PrevText != "" || m.PrevTS != 0) && !s.MayKeepVersion(m) {
		// A first copy can carry a supplied version list or legacy previous
		// wording too. A missing prior row is not permission to retain it.
		m.EditHistory, m.PrevText, m.PrevTS = "", "", 0
	}
	// Appending already holds the bound, but a supplied or previously
	// imported list may be oversized on either the insert or update path.
	// Only decode a nonempty list; ordinary writes keep their fast path.
	if !appendedHistory && m.EditHistory != "" {
		if versions := decodeEditHistory(m.EditHistory); len(versions) > MaxEditHistory {
			encoded, jerr := json.Marshal(versions[len(versions)-MaxEditHistory:])
			if jerr != nil {
				return false, jerr
			}
			m.EditHistory = string(encoded)
		}
	}
	if m.ForwardKey != "" {
		// A linked origin resolves from the peer cache, so a stored name beside a
		// key would only be a second, staler copy of it.
		m.ForwardName = ""
	}
	_, err = tx.Exec(`
INSERT INTO messages (peer_key, msg_id, sender_key, ts, text, media_kind, media_json, entities, out, reply_to, edit_ts, edit_hide, reactions, ttl, inline_buttons, auto_delete, forwarded, forward_key, forward_name, views, replies, comments, forwards, fwd_date, noforwards, edit_history, prev_text, prev_ts, reply_to_top, forum_topic, forum_topic_root)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(peer_key, msg_id) DO UPDATE SET
  -- Telegram sends the same message more than once and not every copy carries
  -- every field: a dialog refresh or a bare update can arrive without the media,
  -- the entities or the keyboard. For the same version, an empty incoming field
  -- keeps what the row already knows, so a partial copy cannot blank a photo, a
  -- link or a keyboard that a complete copy had already filled. A real edit
  -- raises edit_ts, and then the incoming value wins, including an emptied one.
  text = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.text
              WHEN excluded.edit_ts = messages.edit_ts AND excluded.text = '' THEN messages.text
              ELSE excluded.text END,
  media_kind = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.media_kind
                    WHEN excluded.edit_ts = messages.edit_ts AND excluded.media_kind = '' THEN messages.media_kind
                    ELSE excluded.media_kind END,
  media_json = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.media_json
                    WHEN excluded.edit_ts = messages.edit_ts AND excluded.media_json = '' THEN messages.media_json
                    ELSE excluded.media_json END,
  entities = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.entities
                  WHEN excluded.edit_ts = messages.edit_ts AND excluded.entities = '' THEN messages.entities
                  ELSE excluded.entities END,
  -- Within one revision a partial copy cannot erase an explicit value or
  -- change a known hidden edit into a visible one. A new edit has its own flag.
  edit_hide = CASE
    WHEN excluded.edit_ts < messages.edit_ts THEN messages.edit_hide
    WHEN excluded.edit_ts > messages.edit_ts THEN excluded.edit_hide
    WHEN messages.edit_hide = 1 THEN 1
    ELSE COALESCE(excluded.edit_hide, messages.edit_hide) END,
  -- A header with no visible source is distinct from a partial snapshot
  -- without a header. Never keep an old attribution on an explicit bare forward.
  forwarded = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.forwarded
                   ELSE MAX(messages.forwarded, excluded.forwarded) END,
  forward_key = CASE WHEN excluded.edit_ts < messages.edit_ts OR
                          (excluded.edit_ts = messages.edit_ts AND excluded.forwarded = 0)
                      THEN messages.forward_key ELSE excluded.forward_key END,
  forward_name = CASE WHEN excluded.edit_ts < messages.edit_ts OR
                           (excluded.edit_ts = messages.edit_ts AND excluded.forwarded = 0)
                       THEN messages.forward_name ELSE excluded.forward_name END,
  edit_ts = MAX(messages.edit_ts, excluded.edit_ts),
  reactions = excluded.reactions,
  -- View and comment counters only arrive on some copies (history and live
  -- updates carry them, a bare edit or a bot-button reply may not), so a copy
  -- without them keeps what an earlier one reported instead of blanking it.
  -- Delayed history can also carry fewer views than a live update.
  views = MAX(messages.views, excluded.views),
  replies = CASE WHEN excluded.replies > 0 THEN excluded.replies ELSE messages.replies END,
  -- The flag follows the count it describes: a copy that carries a count says
  -- what kind of count it is, and a copy that carries none leaves both alone.
  comments = CASE WHEN excluded.replies > 0 THEN excluded.comments ELSE messages.comments END,
  -- A forward count is a server counter like views: it only grows. The
  -- forwarded post's own date is learned once and kept.
  forwards = MAX(messages.forwards, excluded.forwards),
  fwd_date = CASE WHEN messages.fwd_date <> 0 THEN messages.fwd_date ELSE excluded.fwd_date END,
  inline_buttons = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.inline_buttons
                        WHEN excluded.edit_ts = messages.edit_ts AND excluded.inline_buttons = '' THEN messages.inline_buttons
                        ELSE excluded.inline_buttons END,
  -- A message that came back without media keeps the timer it already had.
  ttl = CASE WHEN excluded.ttl > 0 THEN excluded.ttl ELSE messages.ttl END,
  -- Missing timer data in a partial/offline snapshot cannot make a known
  -- auto-delete message eligible for Keep Deleted.
  auto_delete = MAX(messages.auto_delete, excluded.auto_delete),
  -- Protection is the message's own property and the states are ordered, so
  -- the greater of the two wins: protected beats allowed beats unknown. A copy
  -- that arrives without an answer cannot turn a protected message into an
  -- allowed one.
  noforwards = MAX(messages.noforwards, excluded.noforwards),
  -- The version list is decided above, from the row as it was before this write,
  -- and arrives here as a value: the statement stores it, and the rule that
  -- builds it is one function rather than three expressions the planner
  -- re-evaluates for every message written.
  edit_history = excluded.edit_history,
  prev_text = excluded.prev_text,
  prev_ts = excluded.prev_ts,
  -- The thread root follows the same rule as the rest of the row: a stale copy
  -- cannot move it, and a copy that carries none cannot blank one that does. A
  -- bare update or a dialog refresh says nothing about the thread a message is
  -- in.
  reply_to_top = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.reply_to_top
                      WHEN excluded.reply_to_top > 0 THEN excluded.reply_to_top
                      ELSE messages.reply_to_top END,
  -- The marker and its root are one observation, so they move together or not
  -- at all. The newest known answer wins - a later header that says no replaces
  -- an earlier yes, and a later yes replaces an earlier no - but the root always
  -- comes from the copy that gave the marker, never from an older one. A stale
  -- copy changes neither, and a copy with no header changes neither.
  forum_topic = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.forum_topic
                     WHEN excluded.forum_topic > 0 THEN excluded.forum_topic
                     ELSE messages.forum_topic END,
  forum_topic_root = CASE WHEN excluded.edit_ts < messages.edit_ts THEN messages.forum_topic_root
                          WHEN excluded.forum_topic > 0 THEN excluded.forum_topic_root
                          ELSE messages.forum_topic_root END
`,
		m.PeerKey, m.MsgID, m.SenderKey, m.TS, m.Text, m.MediaKind, m.MediaJSON, m.Entities, boolInt(m.Out), m.ReplyTo, m.EditTS, m.EditHide, m.Reactions, m.TTL, m.InlineButtons, boolInt(m.AutoDelete), boolInt(m.Forwarded || m.ForwardKey != "" || m.ForwardName != ""), m.ForwardKey, m.ForwardName, m.Views, m.Replies, boolInt(m.Comments), m.Forwards, m.FwdDate, m.Noforwards, m.EditHistory, m.PrevText, m.PrevTS, m.ReplyToTop, int(m.ForumTopic), m.ForumTopicRoot)
	if err != nil {
		return false, err
	}
	// Learning either timer after the keep decision landed is the other order
	// of the same rule. Use the effective stored and incoming flags, not only
	// an incoming copy already marked deleted. Remove the row, search entry and
	// pin atomically, and fence any history reply that was already in flight.
	ttl := m.TTL
	if ttl <= 0 && hasPrior {
		ttl = prior.ttl
	}
	if deletedFlag && (autoDeleteFlag || ttl > 0) {
		if _, err := tx.Exec(`DELETE FROM messages WHERE peer_key = ? AND msg_id = ?`, m.PeerKey, m.MsgID); err != nil {
			return false, err
		}
		if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, m.PeerKey, m.MsgID); err != nil {
			return false, err
		}
		if _, err := tx.Exec(`UPDATE dialogs SET pinned_message = 0 WHERE peer_key = ? AND pinned_message = ?`, m.PeerKey, m.MsgID); err != nil {
			return false, err
		}
		if err := tx.Commit(); err != nil {
			return false, err
		}
		s.recordAutoDeleteRemovalLocked(m.PeerKey, m.MsgID)
		return true, nil
	}
	// An ordinary kept copy arrives already marked. Its deletion and payload
	// must land together, so a failed write cannot leave an ordinary visible row.
	if m.Deleted && m.DeletedAt > 0 {
		// The first deletion time is the record of when the message was deleted.
		// A copy that arrives again is not a second deletion, so an already kept
		// row keeps the stamp it has and only a first mark writes one.
		if _, err := tx.Exec(`UPDATE messages
SET deleted = 1,
    deleted_at = CASE WHEN deleted = 1 AND deleted_at > 0 THEN deleted_at ELSE ? END
WHERE peer_key = ? AND msg_id = ?`, m.DeletedAt, m.PeerKey, m.MsgID); err != nil {
			return false, err
		}
		// A kept message keeps its text, not the wording it had before it was
		// deleted. The delete path drops that list for the same reason.
		if err := dropEditHistory(txExec{tx: tx}, m.PeerKey, m.MsgID); err != nil {
			return false, err
		}
	}
	if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, m.PeerKey, m.MsgID); err != nil {
		return false, err
	}
	if strings.TrimSpace(replacing) != "" {
		if _, err := tx.Exec(`INSERT INTO messages_fts (text, peer_key, msg_id) VALUES (?, ?, ?)`, foldSearchText(replacing), m.PeerKey, m.MsgID); err != nil {
			return false, err
		}
	}
	return false, tx.Commit()
}

// Messages returns up to limit cached messages for a peer, oldest first, using
// before as an exclusive upper bound on message id for paging backwards.
// A linked origin is resolved from this account's current peer cache in the
// same query, so a renamed or deleted source is what the header says. A
// name-only attribution is literal text, not a lookup key.
const messageColumns = `peer_key, msg_id, sender_key, ts, text, media_kind, media_json, entities, out, reply_to, edit_ts, edit_hide, reactions, deleted, deleted_at, ttl, prev_text, prev_ts, edit_history, inline_buttons,
    forwarded, forward_key, CASE WHEN forward_key = '' THEN forward_name
                      ELSE COALESCE((SELECT title FROM peers WHERE key = forward_key), '') END,
    views, replies, comments, forwards, fwd_date, noforwards, auto_delete, hidden, reply_to_top, forum_topic, forum_topic_root`

func (s *Store) Messages(peerKey string, before int, limit int) ([]Message, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	q := `SELECT ` + messageColumns + `
FROM messages WHERE peer_key = ?`
	args := []any{peerKey}
	if before > 0 {
		q += ` AND msg_id < ?`
		args = append(args, before)
	}
	// The window is the newest `limit` messages, but the caller renders top to
	// bottom, so it is returned oldest first.
	q += ` ORDER BY msg_id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	msgs, err := scanMessages(rows)
	// The query walks backwards while the chat reads forwards.
	for i, j := 0, len(msgs)-1; i < j; i, j = i+1, j-1 {
		msgs[i], msgs[j] = msgs[j], msgs[i]
	}
	return msgs, err
}

// MessagesAfter returns the next page of messages newer than afterID, oldest
// first, for a reader walking downward through history around a jump.
func (s *Store) MessagesAfter(peerKey string, afterID int, limit int) ([]Message, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	q := `SELECT ` + messageColumns + `
FROM messages WHERE peer_key = ? AND msg_id > ? ORDER BY msg_id ASC LIMIT ?`
	rows, err := s.db.Query(q, peerKey, afterID, limit)
	if err != nil {
		return nil, err
	}
	return scanMessages(rows)
}

// MessagesAround returns a bounded, chronological cache window around a
// message in one chat. If that exact message is gone, it returns no window.
func (s *Store) MessagesAround(peerKey string, id int, radius int) ([]Message, error) {
	if radius < 1 || radius > 100 {
		radius = 20
	}
	rows, err := s.db.Query(`
WITH earlier AS (
  SELECT * FROM messages WHERE peer_key = ? AND msg_id < ? ORDER BY msg_id DESC LIMIT ?
), later AS (
  SELECT * FROM messages WHERE peer_key = ? AND msg_id >= ? ORDER BY msg_id ASC LIMIT ?
), window AS (
  SELECT * FROM earlier UNION ALL SELECT * FROM later
)
SELECT `+messageColumns+`
FROM window
WHERE EXISTS (SELECT 1 FROM messages WHERE peer_key = ? AND msg_id = ?)
ORDER BY msg_id ASC`, peerKey, id, radius, peerKey, id, radius+1, peerKey, id)
	if err != nil {
		return nil, err
	}
	return scanMessages(rows)
}

func scanMessages(rows *sql.Rows) ([]Message, error) {
	defer rows.Close()
	var out []Message
	for rows.Next() {
		var m Message
		var isOut int
		var deleted int
		var protection Protection
		var autoDelete int
		var hidden int
		var comments int
		var forumTopic int
		var forumTopicRoot int
		if err := rows.Scan(&m.PeerKey, &m.MsgID, &m.SenderKey, &m.TS, &m.Text, &m.MediaKind, &m.MediaJSON, &m.Entities, &isOut, &m.ReplyTo, &m.EditTS, &m.EditHide, &m.Reactions, &deleted, &m.DeletedAt, &m.TTL, &m.PrevText, &m.PrevTS, &m.EditHistory, &m.InlineButtons, &m.Forwarded, &m.ForwardKey, &m.ForwardName, &m.Views, &m.Replies, &comments, &m.Forwards, &m.FwdDate, &protection, &autoDelete, &hidden, &m.ReplyToTop, &forumTopic, &forumTopicRoot); err != nil {
			return nil, err
		}
		m.Out = isOut == 1
		m.Deleted = deleted == 1
		m.Noforwards = protection
		m.AutoDelete = autoDelete == 1
		m.ForumTopic = ForumTopicMark(forumTopic)
		m.ForumTopicRoot = forumTopicRoot
		m.Hidden = hidden == 1
		m.Comments = comments == 1
		m.StampPhotoRevision()
		out = append(out, m)
	}
	return out, rows.Err()
}

// GetMessage returns a single cached message.
// TopicID is the forum topic this message is in, and whether it is known to be
// in one at all.
//
// It answers only for a message whose header said yes, and only from the root
// that arrived in that same header: a message marked no is not in a topic, a
// message with an unknown marker is not something to guess about, and a marker
// whose root came from another copy is not an answer at all. Callers that point a window at a topic take the false branch and
// refuse rather than falling back to the forum's General topic, which is what a
// default would quietly do.
func (m Message) TopicID() (int, bool) {
	if m.ForumTopic != ForumTopicYes || m.ForumTopicRoot <= 0 {
		return 0, false
	}
	return m.ForumTopicRoot, true
}

func (s *Store) GetMessage(peerKey string, msgID int) (Message, error) {
	var m Message
	var isOut int
	var deleted int
	var protection Protection
	var autoDelete int
	var hidden int
	var comments int
	var forumTopic int
	var forumTopicRoot int
	err := s.db.QueryRow(`SELECT `+messageColumns+`
FROM messages WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID).Scan(&m.PeerKey, &m.MsgID, &m.SenderKey,
		&m.TS, &m.Text, &m.MediaKind, &m.MediaJSON, &m.Entities, &isOut, &m.ReplyTo, &m.EditTS, &m.EditHide, &m.Reactions,
		&deleted, &m.DeletedAt, &m.TTL, &m.PrevText, &m.PrevTS, &m.EditHistory, &m.InlineButtons, &m.Forwarded, &m.ForwardKey, &m.ForwardName,
		&m.Views, &m.Replies, &comments, &m.Forwards, &m.FwdDate, &protection, &autoDelete, &hidden, &m.ReplyToTop, &forumTopic, &forumTopicRoot)
	m.ForumTopic = ForumTopicMark(forumTopic)
	m.ForumTopicRoot = forumTopicRoot
	m.Out = isOut == 1
	m.Deleted = deleted == 1
	m.Noforwards = protection
	m.AutoDelete = autoDelete == 1
	m.Hidden = hidden == 1
	m.Comments = comments == 1
	m.StampPhotoRevision()
	return m, err
}

// SetMessageViews records a channel post's live view counter from Telegram's
// updateChannelMessageViews. Counters only grow, so a stale smaller value is
// ignored. It reports whether the cached row actually changed.
func (s *Store) SetMessageViews(peerKey string, msgID, views int) (bool, error) {
	if views < 0 {
		return false, nil
	}
	res, err := s.db.Exec(`UPDATE messages SET views = ? WHERE peer_key = ? AND msg_id = ? AND views < ?`,
		views, peerKey, msgID, views)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// SearchHit is a message matched by full-text search.
type SearchHit struct {
	Message
	Title       string `json:"title"`
	PeerDeleted bool   `json:"peer_deleted,omitempty"`
}

// Search runs a full-text query over cached messages.
func (s *Store) Search(query string, limit int) ([]SearchHit, error) {
	return s.SearchPeer(query, "", limit)
}

// searchHitSelect is the shape of a hit, shared by the two ways of matching:
// the word index, and the scan that runs when the word index found nothing.
const searchHitSelect = `
SELECT m.peer_key, m.msg_id, m.sender_key, m.ts, m.text, m.media_kind, m.media_json, m.entities, m.out, m.reply_to, m.edit_ts, m.edit_hide,
       COALESCE(p.title, ''), COALESCE(p.is_deleted, 0)
FROM messages_fts f
JOIN messages m ON m.peer_key = f.peer_key AND m.msg_id = f.msg_id AND m.hidden = 0
LEFT JOIN peers p ON p.key = m.peer_key`

// SearchPeer restricts cached full-text search to one chat when peerKey is set.
//
// Two ways of matching, and the answer is their union. The word index answers
// first, because it is what a prefix search is for. The same words are then
// looked for inside the text as well, because Arabic attaches its article and
// its prepositions to the noun: "كتاب" and "وبالكتاب" are one word to a person
// and two to a tokenizer, so the index alone misses messages the person means.
// Telegram matches inside the text, which is why the same query finds them
// there.
//
// It is a union and not a fallback. Returning the index's answer whenever it had
// one made the result set shrink when a message arrived: with one message in the
// chat the index found nothing and the scan found it, and with two the index
// found one and the scan never ran, so the first hit disappeared from a search
// that had just got more data.
//
// There is no bound on the scan, and that is deliberate. Skipping the scan when
// the word index already fills the page looks free - the page is full either way
// - but it is not: the scan's hits are newer or older than the index's, and the
// page is the newest `limit` of the union. A full page of index hits plus one
// newer message that only the scan finds means the scan's hit belongs on the
// page and the oldest index hit does not, so skipping the scan loses the row the
// search was just asked for. The scan costs what it costs; a search that answers
// a different question than the one asked is not cheaper, it is wrong.
func (s *Store) SearchPeer(query, peerKey string, limit int) ([]SearchHit, error) {
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	words, err := s.searchPeerWords(query, peerKey, limit)
	if err != nil {
		return nil, err
	}
	contains, err := s.searchPeerContains(query, peerKey, limit)
	if err != nil {
		return nil, err
	}
	return mergeSearchHits(words, contains, limit), nil
}

// mergeSearchHits is the union of the two answers: every message once, newest
// first, in the same order both queries return. Two messages from different
// chats can share an id, so the key is the pair.
func mergeSearchHits(wordHits, containsHits []SearchHit, limit int) []SearchHit {
	type key struct {
		peerKey string
		msgID   int
	}
	seen := make(map[key]bool, len(wordHits)+len(containsHits))
	merged := make([]SearchHit, 0, len(wordHits)+len(containsHits))
	for _, list := range [][]SearchHit{wordHits, containsHits} {
		for _, hit := range list {
			k := key{hit.PeerKey, hit.MsgID}
			if seen[k] {
				continue
			}
			seen[k] = true
			merged = append(merged, hit)
		}
	}
	sort.SliceStable(merged, func(i, j int) bool {
		if merged[i].TS != merged[j].TS {
			return merged[i].TS > merged[j].TS
		}
		if merged[i].PeerKey != merged[j].PeerKey {
			return merged[i].PeerKey < merged[j].PeerKey
		}
		return merged[i].MsgID > merged[j].MsgID
	})
	if len(merged) > limit {
		merged = merged[:limit]
	}
	return merged
}

func (s *Store) searchPeerWords(query, peerKey string, limit int) ([]SearchHit, error) {
	q := searchHitSelect + `
WHERE messages_fts MATCH ?`
	args := []any{ftsQuery(query)}
	if peerKey != "" {
		q += " AND m.peer_key = ?"
		args = append(args, peerKey)
	}
	q += " ORDER BY m.ts DESC, m.peer_key, m.msg_id DESC LIMIT ?"
	args = append(args, limit)
	return s.searchHits(q, args)
}

// searchPeerContains looks for every word inside the indexed text rather than at
// the start of a token.
//
// Nothing here can reach LIKE as a wildcard: foldedWords keeps letters and
// digits and drops the rest, so a typed % or _ is already gone by the time the
// pattern is built.
//
// What it costs is the cache, not the query. On a 100k-message cache the word
// index answers in 0.2 ms and this scan measures about 50 ms when nothing
// matches and about 110 ms when many rows do, because the newest matches have to
// be found before the limit can apply. That is why the word index still answers
// first and fills the page when it can, and why the search box waits 180 ms
// after the last keystroke before asking: the scan is paid once per pause, not
// once per letter.
func (s *Store) searchPeerContains(query, peerKey string, limit int) ([]SearchHit, error) {
	words := foldedWords(query)
	if len(words) == 0 {
		return nil, nil
	}
	q := searchHitSelect + "\nWHERE 1 = 1"
	args := make([]any, 0, len(words)+2)
	for _, word := range words {
		q += " AND f.text LIKE ?"
		args = append(args, "%"+word+"%")
	}
	if peerKey != "" {
		q += " AND m.peer_key = ?"
		args = append(args, peerKey)
	}
	q += " ORDER BY m.ts DESC, m.peer_key, m.msg_id DESC LIMIT ?"
	args = append(args, limit)
	return s.searchHits(q, args)
}

func (s *Store) searchHits(q string, args []any) ([]SearchHit, error) {
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SearchHit
	for rows.Next() {
		var h SearchHit
		var isOut, peerDeleted int
		if err := rows.Scan(&h.PeerKey, &h.MsgID, &h.SenderKey, &h.TS, &h.Text, &h.MediaKind, &h.MediaJSON, &h.Entities,
			&isOut, &h.ReplyTo, &h.EditTS, &h.EditHide, &h.Title, &peerDeleted); err != nil {
			return nil, err
		}
		h.Out, h.PeerDeleted = isOut == 1, peerDeleted == 1
		out = append(out, h)
	}
	return out, rows.Err()
}

// WipeAccount drops everything the cache holds about the signed-in account:
// chats, messages, their search rows, peers and media records. Signing out
// calls it, because the next account must not inherit the previous one's
// chats, and one account's private messages must not stay on disk after the
// person has signed out.
func (s *Store) WipeAccount() error {
	tx, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("wipe account: %w", err)
	}
	defer tx.Rollback()
	// Every table that holds one account's own data, not only the chat cache.
	// The Vault index and the download queue are the account's private
	// messages too: a listing that survives a sign-out names posts from a
	// channel the next person on this machine cannot even open. Duplicate rows
	// go before the groups they reference.
	for _, table := range []string{"messages", "messages_fts", "dialogs", "peers", "media", "chat_folders", "hidden_timed_services", "join_requests",
		"vault_duplicate_members", "vault_duplicate_verified", "vault_duplicate_slot_generation", "vault_duplicate_groups",
		"vault_matches", "vault_subtitles", "vault_items", "vault_scans", "downloads", "stand_in_removals"} {
		if _, err := tx.Exec(`DELETE FROM ` + table); err != nil {
			return fmt.Errorf("wipe %s: %w", table, err)
		}
	}
	// A cursor outlives vault_scans in kv unless it is removed explicitly. It
	// contains a peer's scan state and must never resume in a reused store.
	// Keep unrelated KV (device/local preferences) intact.
	if _, err := tx.Exec(`DELETE FROM kv WHERE k GLOB 'vault-scan-cursor:*'`); err != nil {
		return fmt.Errorf("wipe Vault scan cursors: %w", err)
	}
	return tx.Commit()
}

// MediaPath returns the cached file path for a media id, if downloaded.
func (s *Store) MediaPath(id string) (string, bool) {
	var path string
	err := s.db.QueryRow(`SELECT path FROM media WHERE id = ?`, id).Scan(&path)
	if err != nil || path == "" {
		return "", false
	}
	return path, true
}

// SetMediaPath records where a downloaded file lives.
func (s *Store) SetMediaPath(id, path, mime string, size int64) error {
	_, err := s.db.Exec(`INSERT INTO media (id, path, size, mime, fetched_at) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET path = excluded.path, size = excluded.size, mime = excluded.mime, fetched_at = excluded.fetched_at`,
		id, path, size, mime, time.Now().Unix())
	return err
}

// PutKV stores a small string value.
func (s *Store) PutKV(k, v string) error {
	_, err := s.db.Exec(`INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, v)
	if k == KeepKey {
		// The only writer of the switch drops the copy the write path reads.
		s.keepMu.Lock()
		s.keepLoaded = false
		s.keepMu.Unlock()
	}
	return err
}

// GetKV reads a small string value.
func (s *Store) GetKV(k string) (string, bool) {
	var v string
	if err := s.db.QueryRow(`SELECT v FROM kv WHERE k = ?`, k).Scan(&v); err != nil {
		return "", false
	}
	return v, true
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ftsQuery turns arbitrary user input into a safe prefix query: only letters
// and digits survive, each term becomes a prefix, and everything is ANDed.
func ftsQuery(q string) string {
	words := foldedWords(q)
	if len(words) == 0 {
		return "\"\""
	}
	out := make([]string, 0, len(words))
	for _, word := range words {
		out = append(out, word+"*")
	}
	return strings.Join(out, " ")
}

// foldedWords is the query the way the index stores text: folded, and reduced
// to what a tokenizer keeps, one word per element. A query of punctuation and
// emoji therefore has no words at all rather than a syntax error.
func foldedWords(q string) []string {
	fields := strings.Fields(q)
	out := make([]string, 0, len(fields))
	for _, field := range fields {
		clean := strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				return r
			}
			return -1
		}, foldSearchText(field))
		if clean != "" {
			out = append(out, clean)
		}
	}
	return out
}

// foldSearchText is the form the search index stores and the form every query
// is folded to, so both sides agree on what a word is.
//
// Arabic writes one word several ways: with or without the hamza on the alef,
// with the ta marbuta or the ha, with the alef maqsura or the ya, with or
// without the short vowels, and with tatweel stretched through it. A tokenizer
// treats each of those as a different word, so a search for what the person
// typed misses what was actually sent - and the default search scope is this
// index, so that is the search they get.
//
// Only the index's copy and the query go through this. messages.text keeps the
// characters that were sent: the bubble shows them, a copy hands them back, and
// nothing here is allowed to rewrite a message.
func foldSearchText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == 0x0640:
			continue // tatweel: a stretch, not a letter
		case r >= 0x064B && r <= 0x065F, r == 0x0670, r >= 0x06D6 && r <= 0x06ED:
			continue // harakat and Quranic marks: vowels, not consonants
		case r == 0x0622 || r == 0x0623 || r == 0x0625 || r == 0x0671:
			r = 0x0627 // alef with madda, hamza above, hamza below, wasla -> bare alef
		case r == 0x0649:
			r = 0x064A // alef maqsura -> ya
		case r == 0x0629:
			r = 0x0647 // ta marbuta -> ha
		case r >= 0x0660 && r <= 0x0669:
			r = '0' + (r - 0x0660) // Arabic-Indic digits
		case r >= 0x06F0 && r <= 0x06F9:
			r = '0' + (r - 0x06F0) // Extended Arabic-Indic digits
		}
		b.WriteRune(r)
	}
	return b.String()
}

// ensureColumn adds a column to an existing table when it is missing, so an
// older database keeps working after a schema change.
func ensureColumn(db *sql.DB, table, column, decl string) error {
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return fmt.Errorf("inspect %s: %w", table, err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			cid     int
			name    string
			ctype   string
			notnull int
			dflt    sql.NullString
			pk      int
		)
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return err
		}
		if name == column {
			return nil
		}
	}
	if _, err := db.Exec("ALTER TABLE " + table + " ADD COLUMN " + column + " " + decl); err != nil {
		return fmt.Errorf("add %s.%s: %w", table, column, err)
	}
	return nil
}

// SetDialogPinnedMessage records which message the chat pins, or clears it when
// msgID is 0. Pinning is a per-chat fact from Telegram, so it is written
// directly rather than through UpsertDialog, where a snapshot that carries no
// pinned message must leave the known one alone.
func (s *Store) SetDialogPinnedMessage(peerKey string, msgID int) error {
	defer s.dialogMutation(peerKey)()
	_, err := s.db.Exec(`UPDATE dialogs SET pinned_message = ? WHERE peer_key = ?`, msgID, peerKey)
	return err
}

// DialogPinIfListed reads the banner without changing it.
func (s *Store) DialogPinIfListed(peerKey string, ids []int) (int, error) {
	var pinned int
	err := s.db.QueryRow(`SELECT pinned_message FROM dialogs WHERE peer_key = ?`, peerKey).Scan(&pinned)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	if err != nil || pinned == 0 {
		return 0, err
	}
	for _, id := range ids {
		if id == pinned {
			return pinned, nil
		}
	}
	return 0, nil
}

// CompareDialogPin replaces only the banner observed before the lookup.
func (s *Store) CompareDialogPin(peerKey string, observed, remaining int) (bool, error) {
	defer s.dialogMutation(peerKey)()
	res, err := s.db.Exec(`UPDATE dialogs SET pinned_message = ? WHERE peer_key = ? AND pinned_message = ?`, remaining, peerKey, observed)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}
