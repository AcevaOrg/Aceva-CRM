# Slice 14: Messages, Meetings, Announcements

Before/after list of every changed text, for the owner to review. Line numbers are from before the change.
"REMOVED" means the text is gone; "SHORTENED" shows the new text; "KEPT (listed)" is unchanged text that was a judgement call.

Counts: removed 6, shortened 5, kept but listed 5.

Tests changed: none. m14-review line 53 ('1 linked task you can\'t open') still matches. Unit tests run: comms logic (one test needs more than 30 s for its first import on this busy machine; it passes with a longer time limit and the file it loads was not changed), comms mentions: pass.

| File:line (before) | Decision | Before | After | Note |
|---|---|---|---|---|
| comms/components/announcements-screen.tsx:44 | REMOVED | `title="Announcements" description="Company and team news. Important ones are pinned and ask you to confirm you've read them."` | `title="Announcements"` | Heading paragraph (plan REMOVE) |
| comms/components/meetings-screen.tsx:36 | REMOVED | `title="Meetings" description="Meetings you organise or are invited to, with agenda, notes and files in one place."` | `title="Meetings"` | Heading paragraph (plan REMOVE) |
| comms/components/meetings-screen.tsx:258 | KEPT (listed) | `, Monday to Friday. A meeting after midnight is shown on the evening it belongs to.` | (unchanged) | What the calendar shows (12-hour times) |
| comms/components/messages-screen.tsx:63 | SHORTENED | `description="Direct messages, groups and team channels. Only people in a conversation can read it."` | `description="Only people in a conversation can read it."` | Plan wording |
| comms/components/channels-admin-screen.tsx:52 | SHORTENED | `description="Every department and project channel. You manage names, topics, members and moderators here; the messages stay private to each channel's members."` | `description="Messages stay private to channel members."` | Plan wording |
| comms/components/meeting-detail.tsx:137 | SHORTENED | `<Tip content="Calendar integration can be added if the Director approves it.">` | `<Tip content="Not connected to a calendar yet.">` | Plan removes the Director-approval sentence; the disabled 'Add to calendar' button still says why it is off |
| comms/components/meeting-detail.tsx:281 | SHORTENED | `you can&apos;t open (Module 5 decides who sees a task).` | `you can&apos;t open.` | Build-plan reference removed |
| comms/components/new-meeting-sheet.tsx:106 | REMOVED | `<SheetContent size="lg"> <SheetHeader> <SheetTitle>New meeting</SheetTitle> <SheetDescription>Invites appear in each person&apos;s Meetings list and notifications.</SheetDescription> </SheetHeader>` | `<SheetContent size="lg" aria-describedby={undefined}> <SheetHeader> <SheetTitle>New meeting</SheetTitle> </SheetHeader>` | Explains the obvious |
| comms/components/new-meeting-sheet.tsx:170 | REMOVED | `error={errors.agenda?.message} hint="One item per line works well.">` | `error={errors.agenda?.message}>` | Help text; the example in the box shows one item per line |
| comms/components/new-meeting-sheet.tsx:239 | REMOVED | `<p className="text-[12px] text-muted-foreground">Calendar integration (Google or Outlook) can be added later if the Director approves it.</p>` | REMOVED | Plan REMOVE |
| comms/components/new-meeting-sheet.tsx:207 | KEPT (listed) | `Add files on the meeting page once it is created: each file is checked for viruses before anyone can open it.` | (unchanged) | Virus check (plan KEEP) |
| comms/components/edit-meeting-sheet.tsx:108 | REMOVED | `error={errors.agenda?.message} hint="One item per line works well.">` | `error={errors.agenda?.message}>` | Help text; the example in the box shows one item per line |
| comms/components/dialogs.tsx:82 | SHORTENED | `<DialogDescription>Only tasks you can see are listed. The link shows on the message and in the conversation details.</DialogDescription>` | `<DialogDescription>Only tasks you can see are listed.</DialogDescription>` |  |
| comms/components/member-dialogs.tsx:47 | KEPT (listed) | `New members see messages from the moment they are added, never the earlier history.` | (unchanged) | Plan KEEP |
| comms/components/side-panels.tsx:142 | KEPT (listed) | `Members can still read its history, but nobody can send, react, pin or change anything. This cannot be undone here. Your reason is kept in the audit log.` | (unchanged) | Archive effect (plan KEEP) |
| comms/logic.ts:45 | KEPT (listed) | `Messages and files are kept for 2 years (placeholder until the Director confirms the retention period).` | (unchanged) | Retention notice; the bracket is a build note, but it warns the period is not final. Owner to decide |
