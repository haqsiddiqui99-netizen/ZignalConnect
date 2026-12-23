// Opens the database in the current folder the way the app does. Run by db-startup.test.mjs.
const { getDb } = await import("../lib/db.ts");
getDb();
getDb().close();
