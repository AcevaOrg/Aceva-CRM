# Pop-ups for new notifications

When a new notification arrives while someone is signed in with Aceva open, a pop-up appears at the bottom right with its title, its text and a **View** button. The bell and the Notifications page work as before.

## How it behaves

- **When:** the website asks the server for notifications every 30 seconds while the tab is open, and again when you come back to the tab. A pop-up shows within about 30 seconds of the notification being created.
- **Only new ones:** nothing pops up for notifications that were already there when the page opened (the bell's red number counts those), or for ones already read.
- **View:** opens the page the notification points to and marks that notification read. Like every pop-up in the app, it goes away after 3 seconds (it waits while the pointer is on it); the bell keeps the notification.
- **A burst:** up to 3 new notifications get one pop-up each. More than 3 at once become one pop-up, "N new notifications", with **View all**.
- **Not for the page you are on:** a notification whose link is the page already open (a new message in the conversation you are reading) gets no pop-up.
- **Session:** the 30-second look is a passive read (header `X-Aceva-Passive: 1`), so it does not count as activity and never keeps a session open past the idle limit.
- **Demo data:** only on the live API (module m12). With demo data nothing arrives on its own, so nothing pops up.

## Where it is

- `frontend/src/features/system/notification-popups.ts`: the rules (what is new, one each or a summary, skip the open page), with `notification-popups.test.ts`.
- `frontend/src/features/system/components/notification-popups.tsx`: mounted once in the app shell.
- `frontend/src/features/system/hooks.ts`: `useNotifications` now refreshes every 30 seconds (live) and on coming back to the tab.
- No server change and no migration.

## Not done

- Pop-ups reach a tab within 30 seconds, not instantly. Instant delivery would mean sending notifications over the existing WebSocket (a server change).
- No pop-up outside the browser tab (no desktop notification when the tab is in the background). A pop-up that arrived while the tab was hidden is not shown when you return; the bell has it.
