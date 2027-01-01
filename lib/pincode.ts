import { execFile } from "node:child_process";
import { reportError } from "@/lib/alerts";
import { many, run } from "@/lib/db";
import { stateFrom } from "@/lib/tax";

type PinAnswer = { Status?: string; PostOffice?: { District?: string; State?: string; Country?: string; Name?: string }[] | null }[];

function readPinDirectory(pincode: string): Promise<PinAnswer> {
  const url = `https://api.postalpincode.in/pincode/${pincode}`;
  const parse = (body: string) => JSON.parse(body) as PinAnswer;
  return fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) })
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parse(await response.text());
    })
    .catch(
      () =>
        new Promise<PinAnswer>((resolve, reject) => {
          if (process.platform !== "win32") {
            reject(new Error("directory"));
            return;
          }
          execFile(
            "curl.exe",
            ["-fsS", "--max-time", "20", url],
            { windowsHide: true, maxBuffer: 2_000_000 },
            (error, stdout) => {
              if (error) reject(error);
              else {
                try {
                  resolve(parse(stdout));
                } catch (parseError) {
                  reject(parseError);
                }
              }
            },
          );
        }),
    );
}

export async function findPincode(pin: string, read = readPinDirectory) {
  const pincode = pin.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(pincode)) return { ok: false as const, error: "Enter a 6-digit PIN code." };
  try {
    const payload = await read(pincode);
    const offices = payload?.[0]?.Status === "Success" ? payload[0].PostOffice ?? [] : [];
    const counts = new Map<string, { n: number; state: string; country: string }>();
    for (const office of offices) {
      const city = (office.District || office.Name || "").trim();
      const state = stateFrom(office.State || "") || (office.State || "").trim();
      if (!city || !state) continue;
      const current = counts.get(city);
      counts.set(city, { n: (current?.n ?? 0) + 1, state: current?.state || state, country: current?.country || (office.Country || "").trim() || "India" });
    }
    const place = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0];
    if (!place) return { ok: false as const, unknown: true, error: "No place was found for this PIN code. Enter the city, state, and country." };
    return { ok: true as const, city: place[0], state: place[1].state, country: place[1].country || "India" };
  } catch {
    return { ok: false as const, error: "The PIN code directory did not respond. Enter the city, state, and country." };
  }
}

/** An import has no state when the file leaves it blank. These are the people who still need one. */
const NO_STATE = `c.state = '' AND c.country IN ('', 'India') AND c.pincode GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'`;
const DAY = 24 * 60 * 60 * 1000;
/** A PIN code the directory does not know is asked again after this. */
const ASK_AGAIN = 30 * DAY;
const MISSES = 3;
const PAUSE = 300;

const globalForStates = globalThis as { statesRun?: boolean };

/**
 * Fills in missing states from the PIN code, each PIN code looked up once. Only the PIN code leaves the app.
 * A state that is already set is never changed.
 */
export async function fillStates({ now = Date.now(), read = readPinDirectory, pause = PAUSE } = {}) {
  const total = { filled: 0, unknown: 0, failed: 0 };
  if (globalForStates.statesRun) return total;
  globalForStates.statesRun = true;
  try {
    const tried = new Set<string>();
    while (total.failed < MISSES) {
      // Asked again each time, so a run that is busy also picks up what was added since it started.
      const next = many<{ pincode: string }>(
        `SELECT DISTINCT c.pincode FROM customers c JOIN users u ON u.id = c.user_id JOIN providers p ON p.id = u.provider_id
         WHERE ${NO_STATE} AND p.closed_at = '' AND NOT EXISTS (SELECT 1 FROM unknown_pins x WHERE x.pincode = c.pincode AND x.asked_at > ?)
         ORDER BY c.pincode`,
        now - ASK_AGAIN,
      ).find((row) => !tried.has(row.pincode));
      if (!next) break;
      if (tried.size > 0) await new Promise((done) => setTimeout(done, pause));
      tried.add(next.pincode);
      const place = await findPincode(next.pincode, read);
      const state = place.ok ? stateFrom(place.state) : "";
      if (state) {
        total.filled += Number(run(`UPDATE customers AS c SET state = ?, country = 'India' WHERE c.pincode = ? AND ${NO_STATE}`, state, next.pincode).changes);
        run("DELETE FROM unknown_pins WHERE pincode = ?", next.pincode);
      } else if (place.ok || "unknown" in place) {
        run("INSERT OR REPLACE INTO unknown_pins (pincode, asked_at) VALUES (?, ?)", next.pincode, now);
        total.unknown += 1;
      } else {
        // The directory is down after a few of these. The next hourly run goes on.
        total.failed += 1;
      }
    }
    return total;
  } finally {
    globalForStates.statesRun = false;
  }
}

/** Starts a run without waiting for it. */
export function startStates() {
  void fillStates().catch((error) => reportError("states from PIN codes", error, { cooldownMinutes: 6 * 60 }));
}
