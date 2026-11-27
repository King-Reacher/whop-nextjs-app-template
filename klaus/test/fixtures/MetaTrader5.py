"""A stand-in for the MetaTrader5 package so the bridge can be tested without Windows or a broker."""

import json
import os
from collections import namedtuple

TIMEFRAME_M1, TIMEFRAME_M5, TIMEFRAME_M15, TIMEFRAME_M30 = 1, 5, 15, 30
TIMEFRAME_H1, TIMEFRAME_H4, TIMEFRAME_D1, TIMEFRAME_W1, TIMEFRAME_MN1 = 16385, 16388, 16408, 32769, 49153
POSITION_TYPE_BUY, POSITION_TYPE_SELL = 0, 1
ORDER_TYPE_BUY, ORDER_TYPE_SELL = 0, 1
ORDER_TYPE_BUY_LIMIT, ORDER_TYPE_SELL_LIMIT, ORDER_TYPE_BUY_STOP, ORDER_TYPE_SELL_STOP = 2, 3, 4, 5
ORDER_TYPE_BUY_STOP_LIMIT, ORDER_TYPE_SELL_STOP_LIMIT = 6, 7
TRADE_ACTION_DEAL, TRADE_ACTION_PENDING, TRADE_ACTION_SLTP, TRADE_ACTION_MODIFY, TRADE_ACTION_REMOVE = 1, 5, 6, 7, 8
ORDER_FILLING_FOK, ORDER_FILLING_IOC, ORDER_FILLING_RETURN = 0, 1, 2
ORDER_TIME_GTC = 0
TRADE_RETCODE_PLACED, TRADE_RETCODE_DONE, TRADE_RETCODE_DONE_PARTIAL = 10008, 10009, 10010
DEAL_ENTRY_IN, DEAL_ENTRY_OUT, DEAL_ENTRY_INOUT = 0, 1, 2
DEAL_TYPE_BUY, DEAL_TYPE_SELL = 0, 1

LOG = os.environ.get("FAKE_MT5_LOG")

Account = namedtuple("Account", "login server name currency balance equity margin margin_free profit leverage trade_mode trade_allowed")
Terminal = namedtuple("Terminal", "trade_allowed")
Symbol = namedtuple(
    "Symbol",
    "name description digits point spread trade_tick_size trade_tick_value trade_contract_size volume_min volume_max "
    "volume_step trade_stops_level currency_profit filling_mode visible",
)
Tick = namedtuple("Tick", "bid ask time")
Position = namedtuple("Position", "ticket symbol type volume price_open sl tp price_current profit swap time comment")
Order = namedtuple("Order", "ticket symbol type volume_current price_open sl tp comment")
Result = namedtuple("Result", "retcode comment order deal volume price")
Deal = namedtuple("Deal", "ticket position_id symbol type entry volume price profit commission swap time")

SYMBOLS = {
    "XAUUSDm": Symbol("XAUUSDm", "Gold vs US Dollar", 2, 0.01, 20, 0.01, 1.0, 100, 0.01, 50, 0.01, 0, "USD", 1, True),
}
POSITIONS = [Position(111, "XAUUSDm", 0, 0.05, 2640.0, 2630.0, 2670.0, 2651.2, 56.0, 0.0, 1764000000, "")]
ORDERS = [Order(222, "XAUUSDm", 2, 0.02, 2620.0, 2610.0, 2660.0, "")]


def _log(entry):
    if LOG:
        with open(LOG, "a") as f:
            f.write(json.dumps(entry) + "\n")


def initialize(*a, **k):
    return True


def terminal_info():
    return Terminal(True)


def last_error():
    return (1, "Success")


def account_info():
    return Account(5550123, "Exness-MT5Trial", "Divine", "USD", 1000.0, 1056.0, 26.0, 1030.0, 56.0, 500, 0, True)


def symbol_info(name):
    return SYMBOLS.get(name)


def symbols_get(pattern=None):
    needle = (pattern or "").strip("*").lower()
    return [s for s in SYMBOLS.values() if needle in s.name.lower()]


def symbol_select(name, enable=True):
    return name in SYMBOLS


def symbol_info_tick(name):
    return Tick(2650.10, 2650.30, 1764000000)


def positions_get(ticket=None):
    return [p for p in POSITIONS if ticket is None or p.ticket == ticket]


def orders_get(ticket=None):
    return [o for o in ORDERS if ticket is None or o.ticket == ticket]


def copy_rates_from_pos(symbol, tf, start, count):
    out = []
    price = 2600.0
    for i in range(count):
        price += 0.5 if i % 3 else -0.3
        out.append({"time": 1764000000 + i * 3600, "open": price, "high": price + 2, "low": price - 2, "close": price + 0.4, "tick_volume": 100})
    return out


def order_send(request):
    _log(request)
    pending = request.get("action") == TRADE_ACTION_PENDING
    return Result(TRADE_RETCODE_PLACED if pending else TRADE_RETCODE_DONE, "Request executed", 9001, 8001, request.get("volume", 0), request.get("price", 0))


def history_deals_get(start, end):
    return [
        Deal(1, 111, "XAUUSDm", DEAL_TYPE_BUY, DEAL_ENTRY_IN, 0.05, 2640.0, 0.0, 0.0, 0.0, 1764000000),
        Deal(2, 333, "XAUUSDm", DEAL_TYPE_SELL, DEAL_ENTRY_OUT, 0.02, 2660.0, 40.0, -0.5, 0.0, 1764003600),
        Deal(3, 334, "XAUUSDm", DEAL_TYPE_BUY, DEAL_ENTRY_OUT, 0.02, 2655.0, -20.0, -0.5, 0.0, 1764007200),
    ]
