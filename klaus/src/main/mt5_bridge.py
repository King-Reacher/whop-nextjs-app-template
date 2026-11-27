"""Klaus <-> MetaTrader 5 bridge.

Reads one JSON request per line on stdin and writes one JSON reply per line on stdout.
It attaches to the MT5 terminal that is already open and logged in, so no password is needed.
"""

import json
import sys
from datetime import datetime, timedelta, timezone

try:
    import MetaTrader5 as mt5
except ImportError:
    mt5 = None

MAGIC = 260427
_ready = False


class BridgeError(Exception):
    pass


def ensure():
    global _ready
    if mt5 is None:
        raise BridgeError("The MetaTrader5 Python package is missing. Run: pip install MetaTrader5")
    if _ready and mt5.terminal_info() is not None:
        return
    if not mt5.initialize():
        raise BridgeError(
            "Can't connect to MetaTrader 5 (%s). Open the MT5 terminal, log in to your account, "
            "and turn on Algo Trading." % (mt5.last_error(),)
        )
    _ready = True


def resolve(symbol):
    name = str(symbol or "").strip()
    if not name:
        raise BridgeError("No symbol given")
    info = mt5.symbol_info(name)
    if info is None:
        matches = mt5.symbols_get("*%s*" % name) or []
        matches = sorted(matches, key=lambda s: (not s.visible, len(s.name)))
        if not matches:
            raise BridgeError("Your broker has no symbol like %s" % name)
        info = matches[0]
    if not info.visible:
        mt5.symbol_select(info.name, True)
        info = mt5.symbol_info(info.name)
    return info


TIMEFRAMES = {}


def timeframe(tf):
    if not TIMEFRAMES:
        for key in ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN1"]:
            TIMEFRAMES[key] = getattr(mt5, "TIMEFRAME_" + key)
    key = str(tf or "H1").upper()
    if key not in TIMEFRAMES:
        raise BridgeError("Unknown timeframe %s. Use M1, M5, M15, M30, H1, H4, D1, W1 or MN1" % tf)
    return TIMEFRAMES[key]


def position_dict(p):
    return {
        "ticket": p.ticket,
        "symbol": p.symbol,
        "side": "buy" if p.type == mt5.POSITION_TYPE_BUY else "sell",
        "volume": p.volume,
        "open_price": p.price_open,
        "sl": p.sl,
        "tp": p.tp,
        "price": p.price_current,
        "profit": p.profit,
        "swap": p.swap,
        "opened": datetime.fromtimestamp(p.time, timezone.utc).isoformat(),
        "comment": p.comment,
    }


ORDER_NAMES = {}


def order_dict(o):
    if not ORDER_NAMES:
        for name in ["BUY_LIMIT", "SELL_LIMIT", "BUY_STOP", "SELL_STOP", "BUY_STOP_LIMIT", "SELL_STOP_LIMIT"]:
            ORDER_NAMES[getattr(mt5, "ORDER_TYPE_" + name)] = name.lower().replace("_", " ")
    return {
        "ticket": o.ticket,
        "symbol": o.symbol,
        "type": ORDER_NAMES.get(o.type, str(o.type)),
        "volume": o.volume_current,
        "price": o.price_open,
        "sl": o.sl,
        "tp": o.tp,
        "comment": o.comment,
    }


def cmd_account(_):
    ensure()
    a = mt5.account_info()
    if a is None:
        raise BridgeError("MT5 is open but not logged in to an account")
    mode = {0: "demo", 1: "contest", 2: "real"}.get(a.trade_mode, "unknown")
    return {
        "login": a.login,
        "server": a.server,
        "name": a.name,
        "currency": a.currency,
        "balance": a.balance,
        "equity": a.equity,
        "margin": a.margin,
        "free_margin": a.margin_free,
        "profit": a.profit,
        "leverage": a.leverage,
        "mode": mode,
        "trade_allowed": bool(a.trade_allowed) and bool(mt5.terminal_info().trade_allowed),
    }


def cmd_positions(_):
    ensure()
    return [position_dict(p) for p in (mt5.positions_get() or [])]


def cmd_orders(_):
    ensure()
    return [order_dict(o) for o in (mt5.orders_get() or [])]


def cmd_symbol(args):
    ensure()
    s = resolve(args.get("symbol"))
    tick = mt5.symbol_info_tick(s.name)
    return {
        "symbol": s.name,
        "description": s.description,
        "digits": s.digits,
        "point": s.point,
        "bid": tick.bid if tick else None,
        "ask": tick.ask if tick else None,
        "spread": s.spread,
        "tick_size": s.trade_tick_size,
        "tick_value": s.trade_tick_value,
        "contract_size": s.trade_contract_size,
        "volume_min": s.volume_min,
        "volume_max": s.volume_max,
        "volume_step": s.volume_step,
        "stops_level": s.trade_stops_level,
        "currency_profit": s.currency_profit,
        "time": tick.time if tick else None,
    }


def cmd_candles(args):
    ensure()
    s = resolve(args.get("symbol"))
    count = max(10, min(int(args.get("count") or 200), 2000))
    rates = mt5.copy_rates_from_pos(s.name, timeframe(args.get("timeframe")), 0, count)
    if rates is None or len(rates) == 0:
        raise BridgeError("No price history for %s %s (%s)" % (s.name, args.get("timeframe"), mt5.last_error()))
    return {
        "symbol": s.name,
        "digits": s.digits,
        "candles": [
            {
                "time": int(r["time"]),
                "open": float(r["open"]),
                "high": float(r["high"]),
                "low": float(r["low"]),
                "close": float(r["close"]),
                "volume": int(r["tick_volume"]),
            }
            for r in rates
        ],
    }


def filling_for(info):
    modes = info.filling_mode
    if modes & 1:
        return mt5.ORDER_FILLING_FOK
    if modes & 2:
        return mt5.ORDER_FILLING_IOC
    return mt5.ORDER_FILLING_RETURN


def send(request):
    result = mt5.order_send(request)
    if result is None:
        raise BridgeError("MT5 rejected the request: %s" % (mt5.last_error(),))
    if result.retcode not in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_PLACED, mt5.TRADE_RETCODE_DONE_PARTIAL):
        raise BridgeError("MT5 refused: %s (code %s)" % (result.comment, result.retcode))
    return {
        "retcode": result.retcode,
        "comment": result.comment,
        "order": result.order,
        "deal": result.deal,
        "volume": result.volume,
        "price": result.price,
    }


def cmd_place(args):
    ensure()
    s = resolve(args.get("symbol"))
    side = args.get("side")
    kind = args.get("order_type") or "market"
    volume = float(args["volume"])
    sl = float(args.get("sl") or 0)
    tp = float(args.get("tp") or 0)
    if side not in ("buy", "sell"):
        raise BridgeError("side must be buy or sell")
    base = {
        "symbol": s.name,
        "volume": volume,
        "sl": round(sl, s.digits),
        "tp": round(tp, s.digits),
        "deviation": int(args.get("deviation") or 20),
        "magic": MAGIC,
        "comment": str(args.get("comment") or "Klaus")[:31],
        "type_time": mt5.ORDER_TIME_GTC,
    }
    if kind == "market":
        tick = mt5.symbol_info_tick(s.name)
        base.update(
            action=mt5.TRADE_ACTION_DEAL,
            type=mt5.ORDER_TYPE_BUY if side == "buy" else mt5.ORDER_TYPE_SELL,
            price=tick.ask if side == "buy" else tick.bid,
            type_filling=filling_for(s),
        )
    else:
        types = {
            ("buy", "limit"): mt5.ORDER_TYPE_BUY_LIMIT,
            ("sell", "limit"): mt5.ORDER_TYPE_SELL_LIMIT,
            ("buy", "stop"): mt5.ORDER_TYPE_BUY_STOP,
            ("sell", "stop"): mt5.ORDER_TYPE_SELL_STOP,
        }
        if (side, kind) not in types:
            raise BridgeError("order_type must be market, limit or stop")
        base.update(
            action=mt5.TRADE_ACTION_PENDING,
            type=types[(side, kind)],
            price=round(float(args["price"]), s.digits),
            type_filling=mt5.ORDER_FILLING_RETURN,
        )
    return send(base)


def cmd_modify(args):
    ensure()
    ticket = int(args["ticket"])
    pos = mt5.positions_get(ticket=ticket)
    if pos:
        p = pos[0]
        info = mt5.symbol_info(p.symbol)
        sl = p.sl if args.get("sl") is None else float(args["sl"])
        tp = p.tp if args.get("tp") is None else float(args["tp"])
        return send({
            "action": mt5.TRADE_ACTION_SLTP,
            "position": ticket,
            "symbol": p.symbol,
            "sl": round(sl, info.digits),
            "tp": round(tp, info.digits),
            "magic": MAGIC,
        })
    orders = mt5.orders_get(ticket=ticket)
    if orders:
        o = orders[0]
        info = mt5.symbol_info(o.symbol)
        return send({
            "action": mt5.TRADE_ACTION_MODIFY,
            "order": ticket,
            "symbol": o.symbol,
            "price": round(float(args.get("price") or o.price_open), info.digits),
            "sl": round(o.sl if args.get("sl") is None else float(args["sl"]), info.digits),
            "tp": round(o.tp if args.get("tp") is None else float(args["tp"]), info.digits),
            "type_time": mt5.ORDER_TIME_GTC,
        })
    raise BridgeError("No open position or pending order with ticket %s" % ticket)


def cmd_close(args):
    ensure()
    ticket = int(args["ticket"])
    pos = mt5.positions_get(ticket=ticket)
    if not pos:
        raise BridgeError("No open position with ticket %s" % ticket)
    p = pos[0]
    info = mt5.symbol_info(p.symbol)
    volume = float(args.get("volume") or p.volume)
    volume = min(volume, p.volume)
    tick = mt5.symbol_info_tick(p.symbol)
    buy = p.type == mt5.POSITION_TYPE_BUY
    return send({
        "action": mt5.TRADE_ACTION_DEAL,
        "position": ticket,
        "symbol": p.symbol,
        "volume": volume,
        "type": mt5.ORDER_TYPE_SELL if buy else mt5.ORDER_TYPE_BUY,
        "price": tick.bid if buy else tick.ask,
        "deviation": 20,
        "magic": MAGIC,
        "comment": "Klaus close",
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": filling_for(info),
    })


def cmd_cancel(args):
    ensure()
    ticket = int(args["ticket"])
    if not mt5.orders_get(ticket=ticket):
        raise BridgeError("No pending order with ticket %s" % ticket)
    return send({"action": mt5.TRADE_ACTION_REMOVE, "order": ticket})


def cmd_history(args):
    ensure()
    days = max(1, min(int(args.get("days") or 7), 365))
    end = datetime.now(timezone.utc) + timedelta(hours=12)
    start = end - timedelta(days=days, hours=12)
    deals = mt5.history_deals_get(start, end) or []
    out = []
    for d in deals:
        if d.entry not in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT):
            continue
        out.append({
            "ticket": d.ticket,
            "position": d.position_id,
            "symbol": d.symbol,
            "side": "buy" if d.type == mt5.DEAL_TYPE_SELL else "sell",
            "volume": d.volume,
            "price": d.price,
            "profit": d.profit + d.commission + d.swap,
            "time": datetime.fromtimestamp(d.time, timezone.utc).isoformat(),
        })
    return out


COMMANDS = {
    "account": cmd_account,
    "positions": cmd_positions,
    "orders": cmd_orders,
    "symbol": cmd_symbol,
    "candles": cmd_candles,
    "place": cmd_place,
    "modify": cmd_modify,
    "close": cmd_close,
    "cancel": cmd_cancel,
    "history": cmd_history,
    "ping": lambda _: {"pong": True, "package": mt5 is not None},
}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            handler = COMMANDS.get(req.get("cmd"))
            if handler is None:
                raise BridgeError("Unknown command %s" % req.get("cmd"))
            reply = {"id": req_id, "ok": True, "data": handler(req.get("args") or {})}
        except BridgeError as err:
            reply = {"id": req_id, "ok": False, "error": str(err)}
        except Exception as err:
            reply = {"id": req_id, "ok": False, "error": "%s: %s" % (type(err).__name__, err)}
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
