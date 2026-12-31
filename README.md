# prediction-market-quant

Zero-dependency math for prediction markets, in JavaScript and Python, with a read-only Polymarket scanner.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<p align="center">
  <img src="assets/pmq-cli.gif" alt="pmq CLI: Kelly stake, margin removal, arbitrage check and a read-only Polymarket scan" width="820">
</p>

Pure functions for pricing, sizing and scoring positions on venues where a share pays 1.00 if its outcome wins, such as Polymarket and Kalshi. No runtime dependencies, no API keys, no wallet access.

- **JavaScript** (`js/`): CommonJS for Node.js 18+, also exposes `globalThis.PredictionMarketQuant` in the browser.
- **Python** (`python/prediction_market_quant/`): Python 3.9+, standard library only.
- **CLI**: `pmq` (Node) and `python -m prediction_market_quant` (Python), same commands.

Both implementations use the same formulas and are checked by their own test suites.

## Install

```bash
git clone https://github.com/StaRKCrypto/prediction-market-quant.git
cd prediction-market-quant

node --test tests/core.test.js          # JavaScript tests
python3 -m unittest discover -s tests   # Python tests
```

Or install from the checkout:

```bash
npm install .          # gives the `pmq` command
pip install .          # gives the `pmq` command for Python
```

## What it computes

| Area | Functions (JS / Python) | Summary |
|---|---|---|
| Fees | `effectiveBuyPrice` / `effective_buy_price`, `polymarketTakerFee` / `polymarket_taker_fee` | All-in cost per share after Polymarket-style taker fee, slippage and flat fee |
| Implied probability | `impliedProbabilities`, `overround`, `removeMarginProportional`, `removeMarginShin` | Booksum, overround, proportional and Shin margin removal |
| Kelly sizing | `kellyBinary`, `kellyMulti` | Full and fractional Kelly for binary markets and for mutually exclusive multi-outcome markets |
| Arbitrage | `binaryArbitrage`, `multiOutcomeArbitrage` | YES/NO pair cost, buy-all and sell-all dutch books, fee and slippage adjusted |
| Certainty yield | `certaintyYield` | Holding return, simple APR and compounded APY until resolution, after fees |
| EV | `expectedValue`, `breakEvenWinRate` | Expected value per share and per dollar, break-even win rate |
| Calibration | `brierScore`, `logLoss`, `calibrationTable` | Forecast scoring and reliability bins |
| Scanner | `js/scanner.js`, `prediction_market_quant.scanner` | Live Polymarket certainty-yield and dutch-book scan from the public Gamma API |

## Usage

### JavaScript

```js
const pmq = require('prediction-market-quant');

// Quarter Kelly on a YES share priced at 0.50 when you estimate 60%
pmq.kellyBinary({ price: 0.5, probability: 0.6, bankroll: 1000, fraction: 0.25 }).stake;
// 50

// Kelly portfolio across three mutually exclusive outcomes
pmq.kellyMulti({ prices: [0.40, 0.35, 0.30], probabilities: [0.5, 0.3, 0.2] })
  .legs.map((leg) => leg.fullKelly.toFixed(3));
// [ '0.180', '0.020', '0.000' ]

// YES + NO pair costs 0.97, so buying both locks in a profit
pmq.binaryArbitrage({ yesAsk: 0.47, noAsk: 0.50, stake: 97 }).netProfit;
// 3

// Buying at 0.97 and holding 3 days
pmq.certaintyYield({ entryPrice: 0.97, daysToResolution: 3, feeRate: 0.01 }).simpleApr;
```

### Python

```python
from prediction_market_quant import kelly_binary, remove_margin_shin, certainty_yield

kelly_binary(0.5, 0.6, bankroll=1000, fraction=0.25)["stake"]   # 50.0
remove_margin_shin([0.50, 0.30, 0.25])["probabilities"]
certainty_yield(0.97, 3, fee_rate=0.01)["simple_apr"]
```

### CLI

```bash
node js/cli.js kelly --price 0.50 --prob 0.60 --bankroll 1000 --fraction 0.25
python3 -m prediction_market_quant kelly-multi --prices 0.40,0.35,0.30 --probs 0.5,0.3,0.2
python3 -m prediction_market_quant margin --prices 0.50,0.30,0.25
python3 -m prediction_market_quant arb --yes-ask 0.47 --no-ask 0.50 --stake 97
python3 -m prediction_market_quant dutch --yes-asks 0.30,0.30,0.35 --no-asks 0.71,0.71,0.66
python3 -m prediction_market_quant certainty --price 0.97 --days 3 --fee-rate 0.01
python3 -m prediction_market_quant ev --price 0.50 --prob 0.55 --shares 100
python3 -m prediction_market_quant score --predictions 0.8,0.3,0.5 --outcomes 1,0,1
```

Most commands accept `--fee-rate`, `--exponent`, `--slippage`, `--flat-fee-pct` and `--json`. Run `--help` for the full list.

### Live scanner

```bash
python3 -m prediction_market_quant scan --events 500 --top 10
node js/cli.js scan --mode mispricing --json
```

The scanner reads active events from the public Polymarket Gamma API (`gamma-api.polymarket.com`). It places no orders and needs no key. It reports:

- **Certainty candidates**: outcomes whose best ask is between `--min-price` and `--max-price` (default 0.95 to 0.99), ending within `--max-days`, ranked by fee-adjusted simple APR. The NO ask is taken as `1 - YES best bid`.
- **Mispricings**: neg-risk events, where exactly one outcome wins, in which buying every YES at the best ask costs less than 1.00, or selling every YES at the best bid returns more than 1.00, after the market's taker fee. Events with placeholder outcomes that are listed but not active are skipped, because the set of outcomes may still change.

Results use top-of-book prices and do not check depth. Treat them as candidates and read the resolution rules before acting.

## Formulas

Prices `c` are in (0, 1). `p` is your probability estimate.

**Taker fee.** Polymarket charges takers `fee = C * feeRate * p * (1 - p)` for `C` shares at price `p`. The library uses `feeRate * (p * (1 - p)) ** exponent` per share, which is the same when `exponent` is 1, the value on current markets. The all-in buy cost is

```
c = ((price + slippage) + feeRate * ((price + slippage) * (1 - price - slippage)) ** exponent) * (1 + flatFeePct / 100)
```

**Kelly, binary.** Net odds `b = (1 - c) / c`. Full Kelly fraction of bankroll:

```
f* = (p - c) / (1 - c)
```

Fractional Kelly uses `fraction * f*`, and the stake is 0 when `p <= c`.

**Kelly, multi-outcome.** For mutually exclusive outcomes, spending fraction `f_i` of the bankroll on outcome `i` gives wealth `W_j = 1 - sum(f) + f_j / c_j` if outcome `j` wins. The solver maximizes

```
sum_j p_j * log(W_j)    subject to f_i >= 0
```

by coordinate search with pairwise stake transfers. With two outcomes it reproduces the binary formula. When prices sum to less than 1 and the beliefs match the normalized prices, it invests the whole bankroll in proportion to the prices.

**Margin removal.** With implied probabilities `pi_i` and booksum `B = sum(pi_i)`:

```
proportional:  p_i = pi_i / B
Shin (1993):   p_i = (sqrt(z^2 + 4 (1 - z) pi_i^2 / B) - z) / (2 (1 - z))
```

For Shin, `z` is chosen so the `p_i` sum to 1 (closed form for two outcomes, bisection otherwise).

**Arbitrage.**

```
binary buy both:     arbitrage if c_yes + c_no < 1,   ROI = 1 / (c_yes + c_no) - 1
binary sell both:    arbitrage if bid proceeds > 1
multi buy all YES:   arbitrage if sum(c_yes_i) < 1
multi buy all NO:    arbitrage if sum(c_no_i) < n - 1
multi sell all YES:  arbitrage if sum of YES bid proceeds > 1
```

**Certainty yield.** For all-in entry cost `c` and `d` days to resolution:

```
r = (1 - c) / c
simple APR = r * 365 / d
compounded APY = (1 + r) ** (365 / d) - 1
break-even win rate = c
```

The APR assumes the position wins and is held to resolution. It annualizes a short holding period, so short-dated markets show very large APRs, and it ignores the loss if the outcome resolves the other way. One loss at price 0.97 wipes out about 32 wins.

**Expected value and scoring.**

```
EV = shares * (p - c)
EV per dollar = p / c - 1
Brier score = mean((p_i - o_i)^2)
log loss = -mean(o_i log p_i + (1 - o_i) log(1 - p_i))
```

## Disclaimer

This library does arithmetic on prices you provide or read from public APIs. It is not trading advice, and it does not guarantee that any price is executable.

## Contributing

Issues and pull requests are welcome. Starter tasks labelled [good first issue](https://github.com/StaRKCrypto/prediction-market-quant/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22):

- [#1 Add Brier score and log-loss calibration helpers (JS and Python)](https://github.com/StaRKCrypto/prediction-market-quant/issues/1)
- [#2 Add a --json output flag to the CLI scanner](https://github.com/StaRKCrypto/prediction-market-quant/issues/2)
- [#3 Add a GitHub Actions CI workflow](https://github.com/StaRKCrypto/prediction-market-quant/issues/3)

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to run the tests.

## License

[MIT](LICENSE)
