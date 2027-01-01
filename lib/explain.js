// Turns common start and build errors into one plain sentence. The full log is always shown too.
const RULES = [
  [/ON DELETE SET (?:NULL|DEFAULT) \([\s\S]*syntax error at or near "\("/i, () => 'Your migration needs PostgreSQL 15 or newer, and this server runs an older one. Open Databases, press "Upgrade" next to PostgreSQL, then deploy again.'],
  [/password authentication failed for user "?([^"\s]+)|Access denied for user '([^']+)'/i, (m) => `The database refused the login of "${m[1] ?? m[2]}". Open Environment and insert the database login again.`],
  [/No database configured|(?:DATABASE_URL|PGHOST|DB_HOST)\b[^\n]*(?:required|missing|not set|undefined)/i, () => 'It has no database login. Open Environment, choose "Insert database login" and save.'],
  [/database "([^"]+)" does not exist|Unknown database '([^']+)'/i, (m) => `There is no database called "${m[1] ?? m[2]}". Create it under Databases, or correct the name in Environment.`],
  [/ECONNREFUSED[^\n]*:(5432|3306)/, () => 'It cannot reach the database. Check that the database is running (Server page) and that the host in Environment is 127.0.0.1.'],
  [/^(?:\w*Error: )?([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b[^\n]*(?:must|required|missing|not set|not defined|invalid)[^\n]*/m, (m) => `A setting in Environment is missing or wrong: ${m[0].replace(/^\w*Error: /, '').trim().slice(0, 200)}`],
  [/(?:missing|required|set)[^\n]{0,40}?(?:environment )?variables?:?\s+"?([A-Z][A-Z0-9_]{2,})/i, (m) => (/^[A-Z0-9_]+$/.test(m[1]) ? `The environment variable ${m[1]} is missing. Add it under Environment.` : '')],
  [/connection to server at [^\n]*port (?:5432|3306)[^\n]*(?:refused|failed: Connection)|Can't connect to MySQL server/i, () => 'It cannot reach the database. Check that the database is running (Server page) and that the host in Environment is 127.0.0.1.'],
  [/EADDRINUSE[^\n]*?:(\d+)/, (m) => `Port ${m[1]} is already used by another program. Remove the fixed port from the app, or change the port in Setup.`],
  [/(?:ModuleNotFoundError|ImportError): No module named '([^'.]+)/, (m) => `The Python library "${m[1]}" is not installed. Add it to requirements.txt (or pyproject.toml), push, and deploy again. If it is one of your own files, check the folder and the start command.`],
  [/requires a different Python: ([\d.]+) not in '([^']+)'|Requires-Python ([^\s;]+)[\s\S]*No matching distribution found/, (m) => `A library needs another Python version${m[2] ? ` (${m[2]}) than this server has (${m[1]})` : ' than this server has'}. Add that version under Settings, choose it in this service's Setup, and deploy again.`],
  [/incompatible with the project's Python requirement: `([^`]+)`/, (m) => `This project needs Python ${m[1]}. Add a fitting version under Settings, choose it in this service's Setup, and deploy again.`],
  [/requires? (?:a )?Node(?:\.js)? (?:version )?([>=^~v\d][\w.>=<^~| -]*)/i, (m) => `This project needs Node.js ${m[1].trim()}. Add a fitting version under Settings, choose it in this service's Setup, and deploy again.`],
  [/No matching distribution found for (\S+)/, (m) => `Python found no library called "${m[1]}". Check its name and version in requirements.txt.`],
  [/KeyError: '([A-Z][A-Z0-9_]{2,})'/, (m) => `The environment variable ${m[1]} is missing. Add it under Environment.`],
  [/can't open file '([^']+)'/, (m) => `Python cannot find ${m[1].split('/').pop()}. Correct the folder or the start command in Setup.`],
  [/Cannot find (?:module|package) '([^']+)'/, (m) => `"${m[1]}" was not found. If it is a library, run "Reinstall all libraries and deploy"; if it is a file, check the start command.`],
  [/Missing script: "?([^"\n]+)/i, (m) => `package.json has no script called "${m[1]}". Correct the command in Setup.`],
  [/: ([\w./-]+): command not found/, (m) => `The command "${m[1]}" is not installed on this server.`],
  [/heap out of memory|\bKilled\b|signal SIGKILL/, () => 'The server ran out of memory.'],
  [/ENOSPC|No space left on device/i, () => 'The server\'s disk is full.'],
  [/relation "([^"]+)" does not exist|Table '([^']+)' doesn't exist/i, (m) => `The table "${m[1] ?? m[2]}" does not exist yet. Set the command that creates your tables (for example "npm run migrate") in Setup.`],
];
export function explain(log) {
  for (const [pattern, say] of RULES) { const m = pattern.exec(log); const text = m && say(m); if (text) return text; }
  return '';
}
