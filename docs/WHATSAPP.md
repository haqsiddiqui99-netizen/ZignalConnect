# Automatic WhatsApp reminders

The app can send payment reminders by itself through Meta's WhatsApp Business API. Until the steps below are done, nothing changes: the WhatsApp buttons keep opening the message in your own WhatsApp.

All ISPs on Zignal Connect send from **one number**, yours. The message names the ISP. Meta bills **your** account for every message, including those sent by other ISPs' staff.

## 1. Meta account

1. Open a Meta Business account at business.facebook.com and complete business verification if Meta asks for it.
2. At developers.facebook.com create an app of type Business and add the **WhatsApp** product.
3. Add a phone number. Use a **new number** that is not in use on WhatsApp, so your current WhatsApp keeps working.
4. Add a payment method to the WhatsApp account.

## 2. The message template

In WhatsApp Manager, open Message templates and create one:

- Category: **Utility**
- Name: `payment_reminder`
- Language: **English** (code `en`; not English UK or US)
- Variables: **Number**, not Name
- Header and buttons: none
- Footer: `Automatic message. Replies are not read.`
- Body, exactly as below:

```
Hello {{1}}, this is a payment reminder from {{2}}.

Amount: {{3}}
Plan: {{4}}
Due date: {{5}}

Please pay to keep your internet connection running. If you have already paid, please ignore this message.
```

Sample values Meta asks for: `Asha Rao`, `Harbour Fiber`, `₹999`, `Home 100`, `25 Dec 2026`.

Approval can take up to 24 hours. If Meta asks for a wording change, change `WHATSAPP_REMINDER_BODY` in `lib/reminder-text.ts` to match.

## 3. Railway variables

| Variable | Where it comes from |
|---|---|
| `WHATSAPP_TOKEN` | A **permanent** token: Business settings, System users, generate a token with `whatsapp_business_messaging`. The token on the API Setup page expires within a day. |
| `WHATSAPP_PHONE_ID` | WhatsApp, API Setup, Phone number ID (not the phone number itself). |
| `WHATSAPP_REMINDER_TEMPLATE` | `payment_reminder`. Set this **after** Meta approves the template: it is what turns automatic reminders on. |
| `WHATSAPP_APP_SECRET` | App settings, Basic, App secret. |
| `WHATSAPP_VERIFY_TOKEN` | Any long random text you make up. |

Optional: `WHATSAPP_REMINDER_LANGUAGE` if the template is not `en`, and `WHATSAPP_API_URL` (now `https://graph.facebook.com/v26.0`) to move to a newer Meta version.

Type these into Railway yourself. Never put them in the code, in a chat, or on GitHub.

## 4. Delivery reports

Without this step the app shows "sent" but cannot tell when a number is not on WhatsApp.

In the Meta app open WhatsApp, Configuration:

- Callback URL: `https://www.zignalconnect.com/api/whatsapp/webhook`
- Verify token: the same text as `WHATSAPP_VERIFY_TOKEN`
- Subscribe to **messages**

## 5. Try it

1. Add yourself as a subscriber with your own mobile and a bill due within 7 days.
2. On Payments due, press **WhatsApp** on your own row. The message arrives, and the row changes to "WhatsApp delivered".
3. To send every day by itself, open Settings, Renewal reminders, and set "Also send these two reminders on WhatsApp" to Yes. Each ISP owner decides this for their own desk.

## Good to know

- Automatic messages can only use approved wording, so a custom message still opens in your own WhatsApp.
- Each person gets at most one automatic WhatsApp a day. The daily run goes 3 days before each due date and on the due date, between 9 am and 8 pm India time. Somebody with earlier unpaid bills gets it for every new bill too, with the total.
- WhatsApp requires that people agreed to be messaged. Ask when you take the mobile number, and turn off "Send payment reminder" for anyone who objects.
- New numbers have a daily limit on how many people they can message. Meta raises it with good use.
