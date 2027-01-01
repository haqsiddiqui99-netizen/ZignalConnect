// Missing states are filled in from the PIN code. Run by states.test.mjs, with a stand-in PIN code directory.
const { getDb, many, one, run } = await import("../lib/db.ts");
const { customerWorkbook, readCustomerWorkbook } = await import("../lib/customer-book.ts");
const { accountUpdate, saveAccountUpdate } = await import("../lib/import-account.ts");
const { fillStates } = await import("../lib/pincode.ts");
const { getSubscriber } = await import("../lib/queries.ts");
const { INDIAN_STATES, stateFrom } = await import("../lib/tax.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const ids = many("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).map((row) => row.id);
const [a, b, c, d] = ids;
const out = {};

const PLACES = { 400001: "Maharashtra", 605001: "Pondicherry", 744101: "Andaman & Nicobar Islands", 700001: "West Bengal" };
let asked = [];
let down = false;
const read = async (pin) => {
  asked.push(pin);
  if (down) throw new Error("directory");
  const State = PLACES[pin];
  return [State ? { Status: "Success", PostOffice: [{ District: "Town", State, Country: "India" }] } : { Status: "Error", PostOffice: null }];
};
const put = (id, pincode, state = "", country = "") => run("UPDATE customers SET pincode = ?, state = ?, country = ? WHERE id = ?", pincode, state, country, id);
const shown = (id) => { const row = one("SELECT state, country FROM customers WHERE id = ?", id); return [row.state, row.country]; };
const others = () => run("UPDATE customers SET state = 'Goa', country = 'India'");
let now = Date.now();
const fill = async () => { asked = []; const total = await fillStates({ now, read, pause: 0 }); return [total, asked]; };

// Two people share a PIN code, one has a state already, one lives abroad.
others();
put(a, "400001"); put(b, "400001", "", "India"); put(c, "400001", "Gujarat", "India"); put(d, "400001", "", "Nepal");
out.shared = [await fill(), [a, b, c, d].map(shown)];
out.again = await fill();

// Names the directory writes differently.
others();
put(a, "605001"); put(b, "744101");
await fill();
out.names = [shown(a)[0], shown(b)[0], stateFrom("  jammu  & kashmir"), stateFrom("Chattisgarh"), stateFrom("Atlantis"), INDIAN_STATES.every((state) => stateFrom(state) === state)];

// An unknown PIN code is not asked every hour, and does not hold back the next one.
others();
put(a, "400999"); put(b, "700001");
out.unknown = [await fill(), shown(a)[0], shown(b)[0]];
out.hourLater = (await fill())[1];
now += 31 * 24 * 3600e3;
out.monthLater = (await fill())[1];

// The directory is down: a few tries, then the next run goes on.
others();
ids.slice(0, 5).forEach((id, index) => put(id, `11000${index + 1}`));
for (let pin = 110001; pin < 110006; pin += 1) PLACES[pin] = "Delhi";
down = true;
out.down = [await fill(), shown(a)[0]];
down = false;
out.up = [(await fill())[0], ids.slice(0, 5).every((id) => shown(id)[0] === "Delhi")];

// Two runs at the same time ask once.
others();
put(a, "400001");
asked = [];
await Promise.all([fillStates({ now, read, pause: 0 }), fillStates({ now, read, pause: 0 })]);
out.once = asked.length;

// The template and the update of somebody already on the desk.
const book = await readCustomerWorkbook(await customerWorkbook({ plans: ["Home 100"], charges: [], discounts: [] }));
out.template = [book.accounts[0].cells.state, book.accounts[0].cells.accountCategory, book.accounts[0].cells.lineName];
put(a, "400001", "", "");
const update = (state) => accountUpdate(getSubscriber(a, desk), desk, { state }, false, (value) => value);
out.typed = [update("orissa").update.changed, update("").update.changed, update("Atlantis").errors.length];
saveAccountUpdate(getSubscriber(a, desk), update("orissa").update);
out.saved = shown(a)[0];
console.log(JSON.stringify(out));
db.close();
