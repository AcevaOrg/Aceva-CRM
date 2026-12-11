// Aceva browser companion: Windows helper ("native messaging host").
//
// WHAT IT DOES. Every second it looks at which program has the front window and, when that changes, tells the browser
// extension the PROGRAM'S NAME ("Microsoft Excel") and the TITLE OF ITS WINDOW ("Budget 2026.xlsx - Excel"). That is all it
// ever sends.
//
// ABOUT TITLES. A title often holds a document name, sometimes an email subject. So, before anything is sent:
//   - links, email addresses and any number of 8 or more digits are replaced by [link], [email] and [number];
//   - control characters are removed, spaces collapsed, and the title is cut to 150 characters;
//   - browsers and password managers NEVER have a title read at all (a browser's window title is the page title, which Aceva
//     promises never to record; the website's name is reported separately by the extension);
//   - if a file named "no-window-titles" sits next to this program, no title is read for any program (install.ps1
//     -WithoutWindowTitles creates it).
//   The server applies the same rules again to everything it receives.
//
// WHAT IT NEVER DOES. It never reads the content of a window, the screen, the keyboard, the mouse, the clipboard or any file.
// It has no network access of its own and no server address: it only talks to the browser that started it, through the
// browser's standard "native messaging" pipe (standard input and output).
//
// HOW IT RUNS. Not as a service and not at start-up. The browser starts it only while a signed-in Aceva tab is open and
// stops it (closes the pipe, and it exits) when there is none. It is registered for one browser extension only (see
// install.ps1: "allowed_origins").
//
// Build: build.ps1 (uses the C# compiler that ships with Windows). Plain C# 5, one file, so it can be read in a few minutes.
//
// Test commands (not used by the browser):
//   AcevaCompanionHost.exe --once                         print the program in front now, then exit
//   AcevaCompanionHost.exe --name-of <pid>                print the name this helper would report for a process id, then exit
//   AcevaCompanionHost.exe --plain <text>                 print how a name is reduced to a plain program name, then exit
//   AcevaCompanionHost.exe --report <process> <name> <title>   print the exact message that would be sent for such a window

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal static class AcevaCompanionHost
{
    private const string Version = "1.1.0";
    private const int PollMilliseconds = 1000;
    /// <summary>A title that changes while the same program stays in front is sent at most this often.</summary>
    private const int TitleChangeMilliseconds = 5000;
    private const int TitleMaxLength = 150;

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int GetWindowText(IntPtr window, StringBuilder text, int maxCount);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);

    private const uint ProcessQueryLimitedInformation = 0x1000;

    /// <summary>Processes that mean "nobody is working": the lock screen and the sign-in screen.</summary>
    private static readonly HashSet<string> NoProgram = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "LockApp", "LogonUI", "Idle", "System" };

    /// <summary>Browsers and password managers: their window titles are never read. The same rule the server applies to the program's name.</summary>
    private static readonly Regex PrivateTitleProgram = new Regex(
        @"\b(?:chrome|chromium|edge|firefox|brave|opera|vivaldi|safari|browser)\b|keepass|1password|bitwarden|lastpass|dashlane|enpass|nordpass|password",
        RegexOptions.IgnoreCase);

    /// <summary>Process names (without .exe) that are browsers or password managers, whatever they call themselves.</summary>
    private static readonly HashSet<string> PrivateTitleProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "chrome", "msedge", "firefox", "brave", "opera", "opera_gx", "vivaldi", "iexplore", "chromium", "safari", "tor", "librewolf", "waterfox", "arc",
        "keepass", "keepassxc", "1password", "bitwarden", "lastpass", "dashlane", "enpass", "nordpass", "roboform", "keeper"
    };

    private static readonly Regex ControlCharacters = new Regex("[\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]");
    private static readonly Regex Links = new Regex(@"\b(?:https?|ftp|file)://\S+|\bwww\.\S+", RegexOptions.IgnoreCase);
    private static readonly Regex Emails = new Regex(@"[^\s@<>()\[\]""',;:]+@[^\s@<>()\[\]""',;]+\.[^\s@<>()\[\]""',;]+");
    private static readonly Regex LongNumbers = new Regex(@"[0-9](?:[ -]?[0-9]){7,}");
    private static readonly Regex ManySpaces = new Regex(@"\s+");

    private static readonly object WriteLock = new object();
    private static Stream output;

    /// <summary>What is in front: the program's name, its window title (null when there is none or none may be read) and the process name.</summary>
    private sealed class Front
    {
        public string Name;
        public string Title;
        public string Key { get { return (Name ?? "\u0001") + "\u0000" + (Title ?? ""); } }
    }

    private static int Main(string[] args)
    {
        // The test commands print text: use UTF-8, not the console's code page. (The browser pipe below is always UTF-8.)
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args.Length >= 1 && args[0] == "--once")
        {
            Front front = ForegroundProgram();
            Console.WriteLine(front.Name == null ? "(none)" : front.Name);
            return 0;
        }
        if (args.Length >= 2 && args[0] == "--name-of")
        {
            uint pid;
            if (!uint.TryParse(args[1], out pid)) return 2;
            string processName;
            string name = NameOfProcess(pid, out processName);
            Console.WriteLine(name == null ? "(none)" : name);
            return 0;
        }
        if (args.Length >= 2 && args[0] == "--plain")
        {
            string plain = PlainName(args[1]);
            Console.WriteLine(plain == null ? "(none)" : plain);
            return 0;
        }
        if (args.Length >= 4 && args[0] == "--report")
        {
            // What would be sent for a window of process args[1], called args[2], with the title args[3] (titles allowed here).
            Front sample = new Front();
            sample.Name = PlainName(args[2]);
            sample.Title = sample.Name == null ? null : TitleFor(args[1], sample.Name, args[3]);
            Console.WriteLine(AppMessage(sample));
            return 0;
        }

        output = Console.OpenStandardOutput();
        Send("{\"type\":\"hello\",\"helper\":\"" + Version + "\"}");

        // The browser closes our standard input when it wants us to stop (the extension disconnects, or the browser quits).
        Thread reader = new Thread(ReadUntilClosed);
        reader.IsBackground = true;
        reader.Start();

        string last = "\u0002never"; // a value nothing can have, so the first report is always sent
        string lastName = null;
        DateTime lastSent = DateTime.MinValue;
        while (true)
        {
            Front now = ForegroundProgram();
            string key = now.Key;
            if (!string.Equals(key, last, StringComparison.Ordinal))
            {
                // A new program is sent at once; a title that only changes inside the same program waits for the interval.
                bool sameProgram = string.Equals(now.Name, lastName, StringComparison.Ordinal);
                if (!sameProgram || (DateTime.UtcNow - lastSent).TotalMilliseconds >= TitleChangeMilliseconds)
                {
                    last = key;
                    lastName = now.Name;
                    lastSent = DateTime.UtcNow;
                    Send(AppMessage(now));
                }
            }
            Thread.Sleep(PollMilliseconds);
        }
    }

    /// <summary>Messages from the browser are not needed; this only waits for the pipe to close and then ends the helper.</summary>
    private static void ReadUntilClosed()
    {
        try
        {
            Stream input = Console.OpenStandardInput();
            byte[] buffer = new byte[4096];
            while (input.Read(buffer, 0, buffer.Length) > 0)
            {
                // anything the browser sends is ignored
            }
        }
        catch (IOException)
        {
        }
        Environment.Exit(0);
    }

    private static string AppMessage(Front front)
    {
        if (front.Name == null) return "{\"type\":\"app\",\"app\":null}";
        string message = "{\"type\":\"app\",\"app\":\"" + JsonText(front.Name) + "\"";
        if (front.Title != null) message += ",\"title\":\"" + JsonText(front.Title) + "\"";
        return message + "}";
    }

    /// <summary>Writes one message in the browser's format: a 4-byte length (little-endian), then the JSON text (UTF-8).</summary>
    private static void Send(string json)
    {
        byte[] body = Encoding.UTF8.GetBytes(json);
        lock (WriteLock)
        {
            output.Write(BitConverter.GetBytes(body.Length), 0, 4);
            output.Write(body, 0, body.Length);
            output.Flush();
        }
    }

    private static string JsonText(string text)
    {
        return text.Replace("\\", "\\\\").Replace("\"", "\\\"");
    }

    /// <summary>The program that has the front window and the title of that window (Name null when there is none: the lock screen, a system window).</summary>
    private static Front ForegroundProgram()
    {
        Front front = new Front();
        try
        {
            IntPtr window = GetForegroundWindow();
            if (window == IntPtr.Zero) return front;
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid == 0) return front;
            string processName;
            front.Name = NameOfProcess(pid, out processName);
            if (front.Name != null) front.Title = TitleFor(processName, front.Name, WindowTitle(window));
        }
        catch (Exception)
        {
            front.Name = null;
            front.Title = null;
        }
        return front;
    }

    private static string WindowTitle(IntPtr window)
    {
        StringBuilder text = new StringBuilder(512);
        return GetWindowText(window, text, text.Capacity) > 0 ? text.ToString() : null;
    }

    /// <summary>
    /// The title to send for a window: none for browsers and password managers, none when titles are switched off, otherwise
    /// the cleaned title (null when nothing is left).
    /// </summary>
    private static string TitleFor(string processName, string programName, string rawTitle)
    {
        if (string.IsNullOrEmpty(rawTitle)) return null;
        if (File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "no-window-titles"))) return null;
        if (processName != null && PrivateTitleProcesses.Contains(processName)) return null;
        if (PrivateTitleProgram.IsMatch(programName) || (processName != null && PrivateTitleProgram.IsMatch(processName))) return null;
        return CleanTitle(rawTitle);
    }

    /// <summary>Hides links, email addresses and long numbers, removes control characters, collapses spaces and cuts the length.</summary>
    internal static string CleanTitle(string raw)
    {
        string title = ControlCharacters.Replace(raw, " ");
        title = Links.Replace(title, "[link]");
        title = Emails.Replace(title, "[email]");
        title = LongNumbers.Replace(title, "[number]");
        title = ManySpaces.Replace(title, " ").Trim();
        if (title.Length > TitleMaxLength) title = title.Substring(0, TitleMaxLength).TrimEnd();
        return title.Length == 0 ? null : title;
    }

    /// <summary>The program's own name for itself (the "file description" of its executable), reduced to a plain name.</summary>
    private static string NameOfProcess(uint pid, out string processName)
    {
        processName = null;
        string path = PathOfProcess(pid);
        string fileName = null;
        try
        {
            if (path != null) fileName = Path.GetFileNameWithoutExtension(path);
            if (fileName == null) fileName = Process.GetProcessById((int)pid).ProcessName;
        }
        catch (Exception)
        {
            return null;
        }
        processName = fileName;
        if (NoProgram.Contains(fileName)) return null;
        if (string.Equals(fileName, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) return "Windows app"; // Store apps share this host

        string description = null;
        try
        {
            if (path != null) description = FileVersionInfo.GetVersionInfo(path).FileDescription;
        }
        catch (Exception)
        {
        }
        return PlainName(string.IsNullOrWhiteSpace(description) ? fileName : description);
    }

    private static string PathOfProcess(uint pid)
    {
        IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, pid);
        if (handle == IntPtr.Zero) return null;
        try
        {
            StringBuilder path = new StringBuilder(1024);
            int size = path.Capacity;
            return QueryFullProcessImageName(handle, 0, path, ref size) ? path.ToString() : null;
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    /// <summary>
    /// Reduces a name to what the server accepts: letters, digits, spaces and . , _ + ( ) &amp; ' - only, at most 60 characters,
    /// starting with a letter or digit. Anything else becomes a space. A path or a title can therefore never get through.
    /// </summary>
    internal static string PlainName(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return null;
        StringBuilder clean = new StringBuilder();
        foreach (char c in raw)
        {
            bool allowed = char.IsLetterOrDigit(c) || " .,_+()&'-".IndexOf(c) >= 0;
            clean.Append(allowed ? c : ' ');
        }
        string name = Regex.Replace(clean.ToString(), " {2,}", " ").Trim();
        int start = 0;
        while (start < name.Length && !char.IsLetterOrDigit(name[start])) start++;
        name = name.Substring(start);
        if (name.Length > 60) name = name.Substring(0, 60).TrimEnd();
        return name.Length == 0 ? null : name;
    }
}
