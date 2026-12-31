# Chrome Web Store: what to paste when publishing

Upload `browser-extension/dist/aceva-companion-1.1.0.zip` (made by `package.ps1`). Copy each text below into the matching
field of the developer dashboard. Read the data answers yourself before ticking them: they are declarations made in the
company's name.

## Store listing

**Name:** Aceva browser companion

**Summary** (taken from the upload file): While you're signed in to Aceva: reports the front website's name and, with the
Windows helper, the program and window title.

**Description:**

> For staff of the company that runs Aceva. It does nothing for anyone else.
>
> While you are signed in to Aceva, it adds to your own work activity the name of the website that is in front in your
> browser (the site's name only, for example github.com) and for how long.
>
> With the optional Windows helper, installed separately, it also adds the name of the program in front (for example
> Microsoft Excel) and the title of its window (for example a document name). Web links, email addresses and long numbers in
> a title are hidden. Web browsers and password managers never have a title recorded. A title can still contain names of
> people or customers.
>
> While a work tool (for example Salesforce, HubSpot or Visual Studio Code) is in front and the computer is being used, it
> tells the open Aceva page that you are still working, so you are not checked out automatically.
>
> It never records page addresses, page titles, page content, anything you type, screenshots, or anything from private
> windows. When no Aceva tab is signed in, nothing is sent.
>
> You can see everything it sent in Aceva under Activity.

**Category:** Productivity. **Language:** English.

**You also need to add:** at least one screenshot (1280 × 800). The 128 px icon is already in the upload file.

## Privacy

**Single purpose:** Adds the name of the website in front (and, with the optional Windows helper, the program in front and
its window title) to the signed-in employee's work activity in the company's Aceva system.

**Why each permission is needed:**

| Permission | Reason to paste |
|---|---|
| `tabs` | Reads the address of the active tab in order to take its site name only. The rest of the address is never kept or sent. |
| `storage` | Remembers the last report for the browser session, so the same thing is not sent twice. |
| `nativeMessaging` | Talks to the optional Windows helper, which names the program in front. |
| `alarms` | Once a minute, checks whether a work tool is in front, to tell the Aceva page the person is still working. |
| `idle` | Sends "still working" only while the computer is in use: not when it is locked or untouched. Nothing else is read. |
| `scripting` | When the extension is added, connects it to Aceva tabs that are already open, so they need no reload. |
| Access to `https://flow.acevatech.com/*` | The only site it runs on. It hands the names to the signed-in Aceva page, which sends them to the company's server. |

**Remote code:** No. All the code is inside the upload file.

**Data the extension handles** (tick what applies):

- **Web history:** yes (names of websites in front, with times).
- **User activity:** yes (which program is in front, with the Windows helper).
- **Personally identifiable information:** window titles can contain people's or customers' names.

The extension itself contacts no server: it passes the names to the Aceva page. The dashboard's certifications (not sold,
not used for anything unrelated to its single purpose, not used to judge creditworthiness) are for the company to confirm.

**Privacy policy link:** the store asks for a public web page. A draft to publish is in
[`privacy-policy-draft.md`](privacy-policy-draft.md); fill in its bracketed parts first (**decide how long the
records are kept**).

## Distribution

**Visibility:** Unlisted.

**Test instructions for Google's reviewer:** It works only on https://flow.acevatech.com while signed in. Make a separate
test account with no real company data for the review and enter its login in the dashboard's test instructions field
(never in a file in this project). On that account: sign in, visit another website for 10 seconds, come back, and open
Activity, My activity: the site's name is listed.

## After it is published

1. Copy the store link and the **Item ID**.
2. Website: set `NEXT_PUBLIC_COMPANION_STORE_URL` to the link and rebuild. The **Add to Chrome** button then opens this page.
3. Company computers: `rollout\setup-company-pc.ps1 -ExtensionId <Item ID>` installs the Windows helper for every account
   and makes Chrome add the extension (see `docs/BROWSER-COMPANION.md`).
4. A computer set up by hand: give the helper the Item ID (`windows-helper\install.ps1 -ExtensionId <Item ID>`).
