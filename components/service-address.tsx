"use client";

import { lookupOpenDeskPincode, lookupPincode } from "@/lib/actions";
import { INDIAN_STATES } from "@/lib/tax";
import { useRef, useState } from "react";

const COUNTRIES = [
  "India",
  "Afghanistan",
  "Albania",
  "Algeria",
  "Argentina",
  "Australia",
  "Austria",
  "Bangladesh",
  "Belgium",
  "Bhutan",
  "Brazil",
  "Canada",
  "China",
  "Denmark",
  "Egypt",
  "Finland",
  "France",
  "Germany",
  "Greece",
  "Indonesia",
  "Ireland",
  "Israel",
  "Italy",
  "Japan",
  "Kenya",
  "Malaysia",
  "Maldives",
  "Mexico",
  "Nepal",
  "Netherlands",
  "New Zealand",
  "Nigeria",
  "Norway",
  "Pakistan",
  "Philippines",
  "Poland",
  "Portugal",
  "Qatar",
  "Saudi Arabia",
  "Singapore",
  "South Africa",
  "South Korea",
  "Spain",
  "Sri Lanka",
  "Sweden",
  "Switzerland",
  "Thailand",
  "Turkey",
  "United Arab Emirates",
  "United Kingdom",
  "United States",
  "Vietnam",
];

function usePinPlace(pincode: string, city: string, state: string, country: string, openDesk = false) {
  const [pin, setPin] = useState(pincode);
  const [cityName, setCityName] = useState(city);
  const [stateName, setStateName] = useState(state);
  const [countryName, setCountryName] = useState(country || "India");
  const [note, setNote] = useState("");
  const requested = useRef("");

  async function onPin(value: string) {
    const digits = value.replace(/\D/g, "").slice(0, 6);
    setPin(digits);
    requested.current = digits;
    if (digits.length !== 6) {
      setNote("");
      return;
    }
    setNote("Looking up this PIN code…");
    const result = openDesk ? await lookupOpenDeskPincode(digits) : await lookupPincode(digits);
    if (requested.current !== digits) return;
    if (!result.ok) {
      setNote(result.error);
      return;
    }
    setCityName(result.city);
    setStateName(result.state);
    setCountryName(result.country);
    setNote(`${result.city}, ${result.state}, ${result.country}`);
  }

  const states = stateName && !INDIAN_STATES.includes(stateName) ? [stateName, ...INDIAN_STATES] : INDIAN_STATES;
  return { pin, cityName, setCityName, stateName, setStateName, countryName, setCountryName, note, onPin, states };
}

function PlaceFields({
  cityName,
  setCityName,
  stateName,
  setStateName,
  countryName,
  setCountryName,
  states,
  note,
  requiredPlace = true,
  requiredState = requiredPlace,
  hint = true,
  countryChoices,
}: ReturnType<typeof usePinPlace> & { requiredPlace?: boolean; requiredState?: boolean; hint?: boolean; countryChoices?: readonly string[] }) {
  const countries = countryChoices
    ? countryName && !countryChoices.includes(countryName)
      ? [countryName, ...countryChoices]
      : countryChoices
    : [];
  return (
    <>
      <div className="isp-line three">
        <label className="field">
          <span>
            City {requiredPlace ? <i className="req" aria-hidden="true">*</i> : null}
          </span>
          <input name="city" required={requiredPlace} minLength={requiredPlace ? 2 : undefined} value={cityName} onChange={(event) => setCityName(event.target.value)} />
        </label>
        <label className="field">
          <span>
            State {requiredState ? <i className="req" aria-hidden="true">*</i> : null}
          </span>
          <select name="state" required={requiredState} value={stateName} onChange={(event) => setStateName(event.target.value)}>
            <option value="">{requiredState ? "Select state" : "Not set"}</option>
            {states.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            Country <i className="req" aria-hidden="true">*</i>
          </span>
          {countryChoices ? (
            <select name="country" required value={countryName} onChange={(event) => setCountryName(event.target.value)}>
              {countries.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          ) : (
            <input name="country" required minLength={2} maxLength={40} value={countryName} onChange={(event) => setCountryName(event.target.value)} />
          )}
        </label>
      </div>
      {note ? <p className="fine">{note}</p> : hint ? <p className="fine">City, state, and country fill in from the PIN code. You can still change them.</p> : null}
    </>
  );
}

export function ServiceAddressFields({
  mobile = "",
  address = "",
  area = "",
  showArea = false,
  city = "",
  pincode = "",
  state = "",
  country = "India",
  stateLater = false,
}: {
  mobile?: string;
  address?: string;
  area?: string;
  showArea?: boolean;
  city?: string;
  pincode?: string;
  state?: string;
  country?: string;
  /** Somebody imported without a state: other changes can be saved before the state is known. */
  stateLater?: boolean;
}) {
  const place = usePinPlace(pincode, city, state, country);

  return (
    <>
      <div className="row-2">
        <label className="field">
          <span>
            Mobile <i className="req" aria-hidden="true">*</i>
          </span>
          <input
            name="mobile"
            inputMode="numeric"
            required
            minLength={10}
            maxLength={10}
            pattern="[6-9][0-9]{9}"
            title="10-digit mobile number starting with 6, 7, 8, or 9"
            defaultValue={mobile}
          />
        </label>
        <label className="field">
          <span>
            PIN code <i className="req" aria-hidden="true">*</i>
          </span>
          <input
            name="pincode"
            inputMode="numeric"
            required
            maxLength={6}
            pattern="[0-9]{6}"
            title="6-digit PIN code"
            value={place.pin}
            onChange={(event) => void place.onPin(event.target.value)}
          />
        </label>
      </div>
      {showArea ? (
        <label className="field">
          <span>Area or branch</span>
          <input name="area" defaultValue={area} />
        </label>
      ) : null}
      <label className="field">
        <span>
          Service address <i className="req" aria-hidden="true">*</i>
        </span>
        <input
          name="address"
          required
          minLength={4}
          maxLength={160}
          pattern=".*[A-Za-z0-9].*"
          title="Enter the service address, at least 4 characters"
          defaultValue={address}
        />
      </label>
      <PlaceFields
        {...place}
        requiredState={!stateLater}
        hint={false}
        note={place.note || (stateLater && !place.stateName ? "The state is missing. Choose it, or leave it and the app fills it in from the PIN code." : "")}
      />
      {stateLater ? null : <input type="hidden" name="state_shown" value="1" />}
    </>
  );
}

export function IspPincodeFields({
  address = "",
  pincode = "",
  city = "",
  state = "",
  country = "India",
  addressLabel = "Address",
  required = false,
  openDesk = false,
  examples = true,
  addressValue,
  onAddress,
}: {
  address?: string;
  pincode?: string;
  city?: string;
  state?: string;
  country?: string;
  addressLabel?: string;
  required?: boolean;
  openDesk?: boolean;
  examples?: boolean;
  addressValue?: string;
  onAddress?: (value: string) => void;
}) {
  const place = usePinPlace(pincode, city, state, country, openDesk);
  return (
    <>
      <div className="row-2">
        <label className="field">
          <span>
            {addressLabel} {required ? <i className="req" aria-hidden="true">*</i> : null}
          </span>
          {onAddress ? (
            <input
              name="address"
              required={required}
              maxLength={160}
              value={addressValue ?? ""}
              onChange={(event) => onAddress(event.target.value)}
            />
          ) : (
            <input name="address" required={required} maxLength={160} defaultValue={address} />
          )}
        </label>
        <label className="field">
          <span>
            PIN code {required ? <i className="req" aria-hidden="true">*</i> : null}
          </span>
          <input
            name="pincode"
            inputMode="numeric"
            required={required}
            maxLength={6}
            pattern="[0-9]{6}"
            title="6-digit PIN code"
            placeholder={examples ? "400001" : undefined}
            value={place.pin}
            onChange={(event) => void place.onPin(event.target.value)}
          />
        </label>
      </div>
      <PlaceFields
        {...place}
        requiredPlace={required}
        countryChoices={openDesk ? COUNTRIES : undefined}
        note={examples ? place.note : "City, state, and country fill in from the PIN code."}
      />
    </>
  );
}
