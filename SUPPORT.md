# Support

Container History is free. It has no telemetry, ads, or paid tier. A one time tip is welcome but never expected, and nothing in the extension changes whether or not you send one.

The popup footer has a **Support** button. It reads two constants, `SUPPORT_BTC_ADDRESS` and `SUPPORT_XMR_ADDRESS`, near the top of `popup.js`. Both are blank by default, so the dialog shows a plain "no address set up" note until you fill them in. No one should have to trust a wallet address they cannot verify came from you, so nothing is pre filled.

## Setting up a wallet to receive donations

Both options below are non custodial. You hold the keys, nobody else can freeze the funds, and you do not need an account or an identity check just to receive a donation.

### Bitcoin

1. Download a reputable open source wallet from its official site or its official app store listing. Do not follow search ads or links to any domain that is not the project's own. Two good choices:
   - [Sparrow Wallet](https://sparrowwallet.com/) for desktop. It gives you more control and suits a single receive address.
   - [BlueWallet](https://bluewallet.io/) for mobile. It is simpler.
2. Create a new wallet. Write the seed phrase on paper, not in a screenshot or a notes app, and keep it offline. Anyone who has the phrase can spend the funds, so treat it like a vault combination, not a password you can reset.
3. Generate a **receive address**. It is safe to publish. It does not reveal your seed phrase and lets people send funds to you but not spend them.
4. Paste the address into `SUPPORT_BTC_ADDRESS` in `popup.js`.

A fresh address for each donor is more private, because Bitcoin's ledger is public and a reused address links all its donations together. A single fixed address is simpler, and most small projects use one. The choice is yours.

### Monero

Monero hides transaction amounts and addresses by default, so a single fixed address does not have the reuse problem Bitcoin has.

1. Download an official wallet:
   - [Feather Wallet](https://featherwallet.org/) for desktop.
   - [Cake Wallet](https://cakewallet.com/) for mobile.
2. Create a new wallet and back up the seed phrase the same way: on paper, offline.
3. Copy the wallet's main address.
4. Paste it into `SUPPORT_XMR_ADDRESS` in `popup.js`.

## Keeping this safe

- Never share a seed phrase or private key with anyone. That includes a GitHub issue, a support request, and any message claiming to come from Anthropic, Mozilla, or a wallet vendor's "support team". No real support process needs it.
- Only a public receive address belongs in `popup.js` or anywhere else public.
- If you publish on AMO, the Support button ships like any other feature. Nothing needs configuring for store review, because the extension makes no network request and contains no address unless you add one.
