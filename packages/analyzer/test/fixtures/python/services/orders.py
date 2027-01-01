import requests


def fetch_items(session, order_id):
    return session.query("items").filter_by(order_id=order_id).all()


async def list_orders_with_items(session):
    orders = session.query("orders").all()
    results = []
    for order in orders:
        items = fetch_items(session, order.id)
        results.append((order, items))
    return results


def sync_external():
    resp = requests.get("https://api.example.com/orders")
    return resp.json()
