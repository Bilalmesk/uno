package store

import (
	"os"
	"path/filepath"
	"testing"
)

// Clearing or deleting a chat is the moment a person says they do not want that
// conversation. The pictures downloaded from it go with it, and the shared
// custom emoji, which belong to every chat, stay.
func TestClearingAndDeletingAChatRemoveItsCachedMedia(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	write := func(name string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("bytes"), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	photo := write("photo.jpg")
	thumb := write("photo-thumb.jpg")
	neighbour := write("neighbour.jpg")
	emoji := write("emoji.tgs")
	for id, path := range map[string]string{
		"user:1:5":       photo,
		"user:1:5:thumb": thumb,
		"user:10:5":      neighbour,
		"custom:777":     emoji,
	} {
		if err := st.SetMediaPath(id, path, "image/jpeg", 5); err != nil {
			t.Fatal(err)
		}
	}

	if err := st.ClearDialogHistory("user:1"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"user:1:5", "user:1:5:thumb"} {
		if _, ok := st.MediaPath(id); ok {
			t.Fatalf("%s survived a cleared chat", id)
		}
	}
	for _, path := range []string{photo, thumb} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("file %s survived a cleared chat: %v", path, err)
		}
	}
	if _, ok := st.MediaPath("user:10:5"); !ok {
		t.Fatal("another chat's media was removed")
	}
	if _, ok := st.MediaPath("custom:777"); !ok {
		t.Fatal("a custom emoji row was removed")
	}
	if _, err := os.Stat(emoji); err != nil {
		t.Fatalf("a custom emoji file was removed: %v", err)
	}

	// The same on delete, and the neighbour still survives it.
	if err := st.SetMediaPath("chat:3:1", write("group.jpg"), "image/jpeg", 5); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteDialog("user:1"); err != nil {
		t.Fatal(err)
	}
	if _, ok := st.MediaPath("user:10:5"); !ok {
		t.Fatal("another chat's media was removed by a delete")
	}
	if err := st.DeleteDialog("chat:3"); err != nil {
		t.Fatal(err)
	}
	if _, ok := st.MediaPath("chat:3:1"); ok {
		t.Fatal("a deleted chat kept its media row")
	}
}
