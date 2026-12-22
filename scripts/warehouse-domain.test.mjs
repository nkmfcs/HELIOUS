import assert from "node:assert/strict";
import test from "node:test";
import { defaultBoxes, ensureBoxes } from "../src/lib/boxes.ts";
import {
  groupItemsBySize,
  addItemsToStock,
  allocateOrder,
  capItems,
  normalizeStock,
  subtractItems,
} from "../src/lib/inventory.ts";
import { parseOrderText } from "../src/lib/order-parser.ts";
import { orderDebt, workerAccrued, workerOwed, workerPaid } from "../src/lib/stats.ts";
import { COLORS, SIZES } from "../src/lib/types.ts";
import {
  buildPairsAccrual,
  pairsAccrualLabel,
  pairsAmount,
  workerPairs,
} from "../src/lib/worker-pay.ts";

function oldThreeColorStock() {
  const color = Object.fromEntries(SIZES.map((size) => [size, 0]));
  return {
    white: { ...color, 17: 30 },
    black: { ...color, 18: 40 },
    gold: { ...color },
  };
}

test("gray is a first-class warehouse color", () => {
  assert.deepEqual(COLORS, ["white", "black", "gray", "gold"]);
});

test("old backups gain an empty gray stock without changing existing quantities", () => {
  const normalized = normalizeStock(oldThreeColorStock());
  assert.equal(normalized.white[17], 30);
  assert.equal(normalized.black[18], 40);
  assert.equal(normalized.gray[18], 0);
  assert.equal(
    Object.values(normalized.gray).reduce((sum, value) => sum + value, 0),
    0,
  );
});

test("gray orders deduct and cancellation restores the same stock", () => {
  const stock = normalizeStock(oldThreeColorStock());
  stock.gray[18] = 10;
  const shipped = allocateOrder(stock, [{ color: "gray", size: 18, qty: 5 }]);
  assert.equal(shipped.stock.gray[18], 5);
  assert.deepEqual(shipped.items, [{ color: "gray", size: 18, qty: 5 }]);
  assert.equal(addItemsToStock(shipped.stock, shipped.items).gray[18], 10);
});

test("old box maps gain safe defaults for gray", () => {
  const oldBoxes = defaultBoxes();
  delete oldBoxes.gray;
  const boxes = ensureBoxes(oldBoxes);
  assert.equal(boxes.gray[14], 1);
  assert.equal(boxes.gray[28], 1);
});

test("text order parser recognizes gray in Russian and English", () => {
  assert.deepEqual(parseOrderText("Серые\n18-10", "pairs"), [{ color: "gray", size: 18, qty: 10 }]);
  assert.deepEqual(parseOrderText("gray 19-2", "packs"), [{ color: "gray", size: 19, qty: 10 }]);
});

test("text order parser recognizes every Russian color heading", () => {
  assert.deepEqual(
    parseOrderText("Белые\n17-5\nЧерные\n18-5\nСерые\n19-5\nЗолотые\n20-5", "pairs"),
    [
      { color: "white", size: 17, qty: 5 },
      { color: "black", size: 18, qty: 5 },
      { color: "gray", size: 19, qty: 5 },
      { color: "gold", size: 20, qty: 5 },
    ],
  );
});

test("worker summary keeps accruals, payments and outstanding debt separate", () => {
  const state = {
    cash: [
      {
        id: "payment-1",
        kind: "worker",
        workerId: "worker-1",
        amount: 400_000,
      },
      {
        id: "unlinked-payment",
        kind: "worker",
        amount: 50_000,
      },
    ],
    payables: [
      {
        id: "accrual-1",
        workerId: "worker-1",
        amount: 1_000_000,
        paidSum: 400_000,
      },
    ],
  };
  assert.equal(workerAccrued(state, "worker-1"), 1_000_000);
  assert.equal(workerPaid(state, "worker-1"), 400_000);
  assert.equal(workerOwed(state, "worker-1"), 600_000);
});

test("pairs taken from a worker become a debt at that worker's own rate", () => {
  const accrual = buildPairsAccrual({ name: "Швея", rate: 3000 }, 200);
  assert.deepEqual(accrual, { person: "Швея", amount: 600000, pairs: 200, rate: 3000 });
  assert.equal(pairsAmount(200, 3000), 600000);
});

test("pairs accrual is refused without a rate or a valid pair count", () => {
  assert.match(buildPairsAccrual({ name: "Швея" }, 200).error, /ставку/);
  assert.match(buildPairsAccrual({ name: "Швея", rate: 3000 }, 0).error, /пар/);
  assert.match(buildPairsAccrual({ name: "Швея", rate: 3000 }, -5).error, /пар/);
  assert.match(buildPairsAccrual({ name: "Швея", rate: 3000 }, Number.NaN).error, /пар/);
});

test("worker pairs are summed per worker and keep the rate they were taken at", () => {
  const state = {
    payables: [
      { workerId: "a", amount: 600000, paidSum: 0, pairs: 200, rate: 3000 },
      { workerId: "a", amount: 150000, paidSum: 0, pairs: 50, rate: 3000 },
      { workerId: "a", amount: 90000, paidSum: 0 },
      { workerId: "b", amount: 100000, paidSum: 0, pairs: 40, rate: 2500 },
    ],
  };
  assert.equal(workerPairs(state, "a"), 250);
  assert.equal(workerPairs(state, "b"), 40);
  assert.equal(workerPairs(state, "nobody"), 0);
  const format = (n) => String(n);
  assert.equal(pairsAccrualLabel(state.payables[0], format), "200 пар × 3000");
  // Вручную исправленная сумма — подпись «пары × ставка» больше не верна.
  assert.equal(pairsAccrualLabel({ amount: 1, pairs: 200, rate: 3000 }, format), null);
  assert.equal(pairsAccrualLabel(state.payables[2], format), null);
});

import { manualProductionItems } from "../src/lib/production.ts";

test("manual production is not capped by the stock threshold", () => {
  assert.deepEqual(
    manualProductionItems([
      { color: "white", size: 14, qty: 100 },
      { color: "white", size: 14, qty: 25 },
      { color: "black", size: 19, qty: 7 },
    ]),
    [
      { color: "white", size: 14, qty: 125 },
      { color: "black", size: 19, qty: 7 },
    ],
  );
});

test("manual production rejects invalid quantities and sizes", () => {
  for (const qty of [0, -1, 1.5, Infinity])
    assert.equal(manualProductionItems([{ color: "white", size: 14, qty }]), null);
  assert.equal(manualProductionItems([{ color: "white", size: 99, qty: 5 }]), null);
});

test("assembly: picked is capped by request, the rest becomes missing", () => {
  const requested = [
    { color: "white", size: 17, qty: 30 },
    { color: "black", size: 18, qty: 10 },
  ];
  const picked = capItems(
    [
      { color: "white", size: 17, qty: 50 },
      { color: "gold", size: 20, qty: 5 },
    ],
    requested,
  );
  assert.deepEqual(picked, [{ color: "white", size: 17, qty: 30 }]);
  assert.deepEqual(subtractItems(requested, picked), [{ color: "black", size: 18, qty: 10 }]);
});

test("top-up: added pairs leave missing, never below zero", () => {
  const missing = [{ color: "gray", size: 20, qty: 20 }];
  assert.deepEqual(subtractItems(missing, [{ color: "gray", size: 20, qty: 15 }]), [
    { color: "gray", size: 20, qty: 5 },
  ]);
  assert.deepEqual(subtractItems(missing, [{ color: "gray", size: 20, qty: 40 }]), []);
});

test("assembling order has no debt", () => {
  assert.equal(orderDebt({ status: "assembling", totalSum: 90_000, paidSum: 0 }), 0);
  assert.equal(orderDebt({ status: "shipped", totalSum: 90_000, paidSum: 0 }), 90_000);
});

test("сборка группируется по размеру, внутри размера — по цвету", () => {
  const groups = groupItemsBySize([
    { color: "gold", size: 17, qty: 10 },
    { color: "white", size: 18, qty: 15 },
    { color: "white", size: 17, qty: 5 },
    { color: "gray", size: 16, qty: 5 },
  ]);
  assert.deepEqual(
    groups.map((g) => [g.size, g.items.map((i) => i.color)]),
    [
      [16, ["gray"]],
      [17, ["white", "gold"]],
      [18, ["white"]],
    ],
  );
});
