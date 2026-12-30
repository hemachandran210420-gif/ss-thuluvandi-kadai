# SS Thuluvandi Kadai takeaway ordering

A responsive customer menu and a separate, PIN-protected shop dashboard for SS Thuluvandi Kadai. The Node.js server uses only built-in modules and saves menu items, hashed shop credentials, and orders in `data/shop-data.json`.

## Run it

1. Install Node.js if it is not installed.
2. Open a terminal in this project folder and run `node server.js`.
3. Open [http://localhost:3000](http://localhost:3000) for the customer page.
4. Open [http://localhost:3000/admin.html](http://localhost:3000/admin.html) for the shop dashboard. On first visit, create a 6–12 digit PIN.

The shop dashboard is a separate page and its data APIs require a server-side session. Customers can choose a pickup date and a custom pickup time between 8:00 am and 5:30 pm, place orders, and receive email updates when the shop confirms, declines, or marks an order ready. The owner can enable browser notifications while the dashboard is open.

To send email, open the dashboard’s **Email setup** tab, create a [Resend](https://resend.com) account, then enter its API key and a sender address configured in that account. The key is saved to a local `.env` file, which is ignored by Git, and is never sent to the customer browser. Without this setup, orders still save but email delivery is unavailable.

## Before taking public orders

This is a starter for local development. It writes customer names and email addresses to a local JSON file, has no database backups, and browser notifications stop when the dashboard is closed. A public deployment needs HTTPS, a managed database and backups, a push notification service, and privacy/retention practices for customer email addresses. Do not expose this development server directly to the public internet.
