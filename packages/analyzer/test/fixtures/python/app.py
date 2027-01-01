from fastapi import APIRouter
from services.orders import list_orders_with_items, sync_external

router = APIRouter()


@router.get("/orders")
async def get_orders(db):
    return await list_orders_with_items(db)


@router.post("/orders/sync")
def trigger_sync():
    return sync_external()


def unused_helper():
    return 42
