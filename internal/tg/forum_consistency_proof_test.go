package tg

import (
	"context"
	"testing"

	wire "github.com/gotd/td/tg"
)

// A same-count replacement can occur in front of the cursor. Page 1 was
// {30,20}; then 30 was deleted and 40 created. The new list is {40,20,10}.
// Page 2 still returns 10, so the union {30,20,10} has the right cardinality
// but not the right membership. No actual Telegram account is used.
func TestForumConsistencySameCountReplacement(t *testing.T) {
	m := forumManager(t)
	old, anchor, tail := topicRow(30,20,"deleted",0), topicRow(20,20,"anchor",0), topicRow(10,20,"tail",0)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count:3, Pts:100, Topics: []wire.ForumTopicClass{old,anchor}, Messages:witness(old,anchor)},
		{Count:3, Pts:102, Topics: []wire.ForumTopicClass{tail}, Messages:witness(tail)},
	}}
	list,err := m.topics(context.Background(),api,live(),"channel:20")
	if err != nil {t.Fatal(err)}
	if len(api.calls)!=2 || api.calls[1].OffsetTopic!=20 {t.Fatalf("cursor calls: %+v",api.calls)}
	t.Logf("first snapshot [30 20 10], final snapshot [40 20 10], actual %+v",list)
	if list.Complete {t.Fatalf("false complete across changed event count: %+v",list)}
}

// A deletion witness for an already-read ID must not be silently ignored.
// A stable list cannot include a row confirmed deleted.
func TestForumConsistencyPreviouslySeenDeletion(t *testing.T) {
	m := forumManager(t)
	old, anchor, tail := topicRow(30,20,"deleted",0), topicRow(20,20,"anchor",0), topicRow(10,20,"tail",0)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count:3,Pts:100,Topics: []wire.ForumTopicClass{old,anchor}, Messages:witness(old,anchor)},
		{Count:3,Pts:102,Topics: []wire.ForumTopicClass{&wire.ForumTopicDeleted{ID:30},tail}, Messages:witness(tail)},
	}}
	list,err:=m.topics(context.Background(),api,live(),"channel:20")
	if err!=nil {t.Fatal(err)}
	t.Logf("explicit tombstone 30; actual %+v",list)
	for _,row:=range list.Topics {if row.ID==30 {t.Errorf("confirmed deleted topic retained: %+v",row)}}
	if list.Complete {t.Errorf("false complete across tombstone: %+v",list)}
}

func TestForumConsistencyOrderChange(t *testing.T) {
	m := forumManager(t)
	first,tail:=topicRow(30,20,"first",0),topicRow(10,20,"tail",0)
	api:=&fakeTopicRPC{pages:[]*wire.MessagesForumTopics{
		{Count:2,Pts:100,OrderByCreateDate:false,Topics:[]wire.ForumTopicClass{first},Messages:witness(first)},
		{Count:2,Pts:100,OrderByCreateDate:true,Topics:[]wire.ForumTopicClass{tail}},
	}}
	list,err:=m.topics(context.Background(),api,live(),"channel:20")
	if err!=nil {t.Fatal(err)}
	if list.Complete {t.Fatalf("false complete under changed cursor ordering: %+v",list)}
}
