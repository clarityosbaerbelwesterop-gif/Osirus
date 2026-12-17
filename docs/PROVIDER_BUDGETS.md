# Subscription funding

A paid EUR subscription invoice for a known Osirus customer reserves 60% after the estimated EU card fee of 1.5% plus €0.25. Amounts below are cents. Discounts reduce the paid amount. The retained amount is before hosting, currency changes, refunds and other costs. It is not guaranteed profit.

| Plan      | Gross | Fee estimate | UnoRouter | OpenRouter | Retained |
| --------- | ----: | -----------: | --------: | ---------: | -------: |
| Pro       |  2000 |           55 |       583 |        584 |      778 |
| Developer |  5000 |          100 |      1470 |       1470 |     1960 |
| Ultra 100 | 10000 |          175 |      2947 |       2948 |     3930 |
| Ultra 200 | 20000 |          325 |      5902 |       5903 |     7870 |

Each invoice has one immutable split. Migration 041 leaves old rows unallocated. Review old balances separately. Mixed products, unsupported billing reasons, truncated invoices and amounts above the monthly price require manual review.

## Reconcile a purchase

1. Check Stripe for refunds, disputes and the actual fee before spending. Subsequent reversals need manual reconciliation. Deduct any adjustments from the spendable amount.
2. Open Settings → Modelle with a verified owner account. Follow the [UnoRouter billing](https://unorouter.com/de/billing) or [OpenRouter credits](https://openrouter.ai/settings/credits) link. Check the recipient, USD conversion and total EUR debit including fees. Wait for more invoices if the provider minimum exceeds its available budget.
3. After the provider confirms credit, record its receipt ID and the actual EUR debit. The receipt reduces that provider's outstanding budget. The provider reports the USD balance separately. Keep the receipt ID free of personal data.

The default mode never sends money. Stripe Issuing is optional and requires separate enablement including access to the balance transfer API. Its existing transfer funds a shared card balance only. A timeout or missing transfer ID needs a Stripe check before any manual movement. Even a confirmed internal transfer leaves both provider budgets open. Reconcile any provider-side automatic card charges with receipts, too. Never infer a purchase from a balance change.
