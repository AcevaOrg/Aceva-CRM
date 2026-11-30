/**
 * The tracking policy every employee accepts on first login (plan §8 fair-use rules).
 * Shown in the first-login wizard, My account and Activity ("Fair use").
 */
/** Raised when the wording changes, so a later acceptance check can ask staff to accept the new text. 2026-11.2: the browser tab. 2026-11.3: the websites and programs in front (browser companion and its Windows helper). */
export const POLICY_VERSION = "2026-11.3";

export const TRACKING_RECORDED = [
  "When you log in and out, and from which device and approximate city",
  "Active and idle time while the app is open",
  "Screens you open and actions you take inside the system",
  "Whether the Aceva browser tab is in front or in the background, for how long, and which tab of a screen you open",
  "With the Aceva browser companion installed: the name of the website that is in front in your browser while you are signed in to Aceva (for example github.com), and for how long",
  "With the companion's Windows helper installed: the name of the program that is in front on your work computer while you are signed in to Aceva (for example Microsoft Excel), the title of its window (for example the name of the document), and for how long. Email addresses, web links and long numbers in a title are hidden before it is stored, and browsers and password managers never have a title recorded",
  "Changes you make (old and new value)",
  "Opening sensitive records such as payslips or bank details",
  "For sales staff: work counts from company accounts on Apollo, MillionVerifier and outreach mailboxes",
];

export const TRACKING_NEVER = [
  "Screen recording or screenshots",
  "Keystrokes, camera or microphone",
  "The text of your emails or private messages",
  "GPS location (only the approximate city from the network)",
  "What is on other websites: only the site's name is seen, never the page address, the page title, its content or what you type",
  "Page titles of websites, private (incognito) windows, the content of any program or window, personal accounts or personal devices",
  "Anything while you are not signed in to Aceva: the companion sends nothing when no Aceva tab is open",
];
