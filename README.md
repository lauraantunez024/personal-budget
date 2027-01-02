# Personal budget

A private budgeting dashboard that runs on your own computer. It shows what you earn from each source and where it goes, splits your money into envelopes, and has an Investing section for making and selling digital products.

## Start it

You need [Node.js](https://nodejs.org) 22.13 or newer. In this folder, run:

```bash
npm install
```

To look around with made-up numbers first:

```bash
npm run demo
```

To use it for real, start it and open <http://localhost:4173>:

```bash
npm start
```

It works right away with CSV files and accounts you update by hand. The three connections below are optional, and you can add them in any order. Each needs keys in a file named `.env`. Create it by copying the example, then restart the app after you change it:

```bash
cp .env.example .env
```

## Add your accounts

There are two ways, and you can mix them. Use only one way for each account, because the app can't tell that both hold the same transactions.

| Account | Automatic (Plaid, below) | By hand |
|---|---|---|
| Checking and savings | Transactions and balance | Import a CSV from your bank, and enter today's balance |
| Credit cards | Transactions and what you owe | Import a CSV from the card, and enter what you owe |
| Loans and mortgages | Balance, if your lender is offered | **Accounts > Add by hand**, type *Loan or mortgage*, and update what you owe now and then |

- **Add every card you use.** Purchases count as spending on the day you make them. Paying the card from checking counts as a transfer, so nothing is counted twice. If a card is missing here, its purchases are missing too.
- **Loan payments** from checking count as spending, under *Debt payments*, or *Housing* for a mortgage. The loan's balance is only shown in what you owe and your net worth. It doesn't reduce Ready to assign.
- **Importing** works with any CSV that has a date, a description and an amount. You check the columns first. Importing the same file twice doesn't create duplicates.
- After importing, glance over the Spending page. If a card payment shows as spending, change it to a transfer and tick "Do this for every payment like this one".

## Connect your bank (Plaid)

1. Create an account at [dashboard.plaid.com](https://dashboard.plaid.com). At the time of writing, new US and Canadian accounts get a free Trial plan with 10 real bank connections. Removing a bank doesn't give its connection back.
2. Copy your client ID and production secret into `.env`, and set `PLAID_ENV=production`.
3. Restart, then choose **Accounts > Connect a bank**.

You sign in to your bank inside Plaid's window, so this app never sees your bank password. Income and spending then update when the app starts and every six hours while it's open.

## Connect PayPal

1. Open a PayPal Business account, which is free.
2. At [developer.paypal.com](https://developer.paypal.com/dashboard/applications/live), create a live app and turn on **Transaction search** for it. This can take several hours to start working.
3. Copy the client ID and secret into `.env`, and set `PAYPAL_ENV=live`.

The app only reads your balance and history. **It can't move money.** When you choose **Send extra money**, it sets the amount aside, you make the transfer in PayPal, and it's ticked off once your bank shows it.

## Turn on AI

AI suggests and makes products, using Anthropic's Claude. It's a paid service, separate from a claude.ai subscription.

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

The simplest route is to create a key in the [Claude Console](https://platform.claude.com) and put it in `.env` as `ANTHROPIC_API_KEY`.

- Ideas and products are limited to what's in your investing fund (market checks are explained below), and each request's actual cost is recorded there. Prices are set at the top of `server/workshop.js`; update them if Anthropic's change. Also set a spending limit in the Console as a second safeguard.
- Only product ideas, the products themselves and your "About you" note are sent. Your transactions and balances never are.
- The model used, Claude Opus 5.6, requires Anthropic to keep requests for 30 days.

## How the numbers work

- **Ready to assign** is the money in your budget accounts, minus what's in envelopes, the investing fund and transfers planned for PayPal. Credit card debt counts against it.
- **Envelopes** go down when you spend in their categories. Leftovers carry over to the next month. An overspent envelope takes the difference from Ready to assign.
- **Transfers** between your own accounts and card payments aren't income or spending. If the app labels something wrongly, edit it on the Spending page and tick "Do this for every payment like this one".
- **PayPal** is shown separately and isn't part of your budget until you move the money to your bank.
- Only US dollars are supported.

## Choosing who to sell to

When you ask for ideas, name a group with a specific need, such as quilters or RV travelers. All four ideas are made for that group, and market checks use each idea's audience. The app remembers your choice.

Tick **Easy to use** for large print, strong contrast, plain steps and printable pages. You can also switch it on or off when you make a product or ask for changes.

## Checking an idea before you make it

Each idea on the Investing page has three steps:

1. **Market check.** Looks for demand in several places and rates five things: whether people pay, whether the problem is real, whether enough people care, whether existing options fall short, and whether you can reach buyers. Each rating needs evidence you can open. Fixed rules, not AI, turn the ratings into *Worth testing*, *Mixed evidence*, *Skip for now* or *Not enough evidence*. With two or more checked ideas, a table compares them.
   - $0.50 of the fund is held while it runs, plus $0.05 if X is on, and the actual cost is charged. To keep it cheap, the AI does one web search and reads up to 8 results from each other place. Page sizes can't be capped exactly, so in rare cases it could cost slightly more than the hold.
   - **Add what you found** has ready-made searches for Reddit, X, Etsy, Google Trends and YouTube. Notes you save are weighed in the next check.
2. **Demand test.** You choose what counts as a yes, set a goal, ask real people and record the result. Making a product that hasn't passed is possible, but the app asks you to confirm.
3. **Break-even.** The number of sales that covers what you spent plus the value of your time. Until you have sales, it assumes fees of 8.49% plus $0.49, based on Payhip's free plan and PayPal's usual US rate.

After 30 days on sale, the app suggests keeping, changing or dropping the product. Passing every step makes a sale more likely, not certain.

## Learning from your results

**What your results show** on the Investing page follows each product and everything made to follow it.

- **Paying for itself** means at least 3 sales, enough to cover AI costs and your time, and still selling. The app then offers **Suggest follow-ups** for the same buyers. **Slowing down** means sales in the last 30 days are less than half of the 30 days before, or have stopped.
- **Patterns** compares products that share something, such as buyers, type, price or a passed demand test, with the rest. It needs at least 3 products on each side, each on sale for 30 days, and says *Early hint* until there are 8. Patterns show what went together, not the cause.
- Each new idea shows how your similar products did. That's kept apart from its market score, so past luck can't hide weak demand.
- With **Learn from my results** ticked, AI gets each product's title, buyers, price, number of sales, whether it paid for itself and your lessons. It doesn't get the amounts you earned. Three of its four ideas build on what worked and one tries something new.

Credit every sale to its product, and enter your hours, or the results will be wrong. Videos only count once a sale is credited to them.

## Reviews and success stories

Save what buyers tell you on the Investing page: their exact words, who said it, where it came from, and whether they agreed to be quoted. **Ask for a review** copies a short message to send to buyers, and **Copy approved quotes** copies only the quotes you have permission to use. Reviews stay on your computer and are never sent to AI. If you gave someone a free copy or anything else for a review, say so wherever you use it.

### Add more places for market checks to look

Web search, Stack Exchange and Hacker News work once AI is on. The rest are optional. Add their keys to `.env` and restart. The app uses each site's official connection and doesn't scrape pages, because sites such as Reddit forbid it and ban accounts for it. Only the evidence summary and links are saved, never usernames or whole posts.

| Place | How to turn it on |
|---|---|
| YouTube | In the [Google Cloud console](https://console.cloud.google.com), create a project, turn on **YouTube Data API v3** and create an API key. Free within a daily limit. |
| Reddit | Reddit has to approve your request first, and business use may need a contract. Say that you're researching products to sell and that AI summarizes the posts. Then add the app's client ID and secret. |
| X | In the [X developer console](https://console.x.com), create an app, buy credit and copy its bearer token. Each post read was $0.005 in early 2027, and a check reads up to 10. Set a spending limit there. |
| Etsy | Register an app at [etsy.com/developers](https://www.etsy.com/developers), describe this use, and add its keystring and shared secret once approved. |

## Selling products

| You make | Sell it on | How you're paid |
|---|---|---|
| PDFs | Payhip first, Etsy later | Payhip pays into PayPal. Etsy pays your bank. |
| Web tools and generators | Payhip | PayPal |
| YouTube packages | Your own channel, or Payhip as a script package | Ads pay your bank, once YouTube accepts your channel. Payhip pays into PayPal. |

A YouTube package has the script, titles, thumbnail idea, description, tags and clip ideas. It isn't a finished video; you record and edit that part.

When you approve a product, the app adds its upload dates to the schedule on the Investing page. Nothing is published for you, and there's no guarantee that a product will sell.

## Your data

Everything is in the `data` folder: `data/real/budget.db` and `data/real/products`. To back up, close the app and copy that folder. It isn't encrypted and it holds the key that lets Plaid read your transactions, so turn on your computer's disk encryption (FileVault or BitLocker) and don't put the folder anywhere shared. The app has no password and only accepts connections from this computer, so don't expose it to the internet.

## For developers

```bash
npm test
```

Node, Express and SQLite on the server; plain JavaScript in `public`, with no build step.
