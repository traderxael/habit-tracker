import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createCtx } from "./helpers.js";

const routesDir = path.resolve(__dirname, "..", "routes");
const OWNED = ["habits", "goals", "debts", "transactions", "categories"];

function statements(file: string) {
  const src = readFileSync(path.join(routesDir, file), "utf8");
  const out: { sql: string; index: number }[] = [];
  const re = /prepare\(\s*(`[^`]*`|"[^"]*"|'[^']*')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    out.push({ sql: m[1].slice(1, -1), index: m.index });
  }
  return out;
}

describe("scope de propietario en las mutaciones", () => {
  it("todo UPDATE/DELETE sobre tablas con dueño lleva user_id = ?", () => {
    const offenders: string[] = [];
    for (const file of readdirSync(routesDir).filter((f) => f.endsWith(".ts"))) {
      for (const { sql, index } of statements(file)) {
        const mutatesOwned = new RegExp(`\\b(UPDATE|DELETE\\s+FROM)\\s+(${OWNED.join("|")})\\b`, "i").test(sql);
        if (mutatesOwned && !/\buser_id\s*=\s*\?/.test(sql)) {
          offenders.push(`${file}:~${src_line(file, index)}: ${sql.replace(/\s+/g, " ").slice(0, 90)}`);
        }
      }
    }
    expect(offenders, `sentencias sin scope de usuario:\n${offenders.join("\n")}`).toEqual([]);
  });
});

function src_line(file: string, index: number) {
  return readFileSync(path.join(routesDir, file), "utf8").slice(0, index).split("\n").length;
}

describe("una cuenta no puede escribir datos de otra", () => {
  it("404 y datos intactos al editar/borrar un hábito ajeno", async () => {
    const owner = await createCtx();
    const attacker = await createCtx();
    const created = await request(owner.app).post("/api/habits").set("Authorization", owner.auth)
      .send({ name: "Meditar" });
    expect(created.status).toBe(201);
    const id = created.body.habit.id;

    const put = await request(attacker.app).put(`/api/habits/${id}`).set("Authorization", attacker.auth)
      .send({ name: "Secuestrado" });
    expect(put.status).toBe(404);
    const del = await request(attacker.app).delete(`/api/habits/${id}`).set("Authorization", attacker.auth);
    expect(del.status).toBe(404);

    const mine = await request(owner.app).get("/api/habits").set("Authorization", owner.auth);
    const stillThere = mine.body.habits.find((h: { id: number }) => h.id === id);
    expect(stillThere?.name).toBe("Meditar");
  });

  it("404 y datos intactos al editar/borrar una deuda ajena", async () => {
    const owner = await createCtx();
    const attacker = await createCtx();
    const created = await request(owner.app).post("/api/debts").set("Authorization", owner.auth)
      .send({ name: "Tarjeta", total_cents: 30000 });
    const id = created.body.debt.id;

    const put = await request(attacker.app).put(`/api/debts/${id}`).set("Authorization", attacker.auth)
      .send({ total_cents: 1 });
    expect(put.status).toBe(404);
    expect((await request(attacker.app).delete(`/api/debts/${id}`).set("Authorization", attacker.auth)).status)
      .toBe(404);

    const mine = await request(owner.app).get("/api/debts").set("Authorization", owner.auth);
    expect(mine.body.debts.find((d: { id: number }) => d.id === id)?.totalCents).toBe(30000);
  });

  it("404 y datos intactos al editar/borrar un movimiento ajeno", async () => {
    const owner = await createCtx();
    const attacker = await createCtx();
    const created = await request(owner.app).post("/api/transactions").set("Authorization", owner.auth)
      .send({ type: "expense", amount_cents: 4500, date: "2026-09-05" });
    expect(created.status).toBe(201);
    const id = created.body.transaction.id;

    const put = await request(attacker.app).put(`/api/transactions/${id}`).set("Authorization", attacker.auth)
      .send({ amount_cents: 1, date: "2026-09-05" });
    expect(put.status).toBe(404);
    expect((await request(attacker.app).delete(`/api/transactions/${id}`).set("Authorization", attacker.auth)).status)
      .toBe(404);

    const mine = await request(owner.app).get("/api/transactions?month=2026-09").set("Authorization", owner.auth);
    expect(mine.body.transactions.find((t: { id: number }) => t.id === id)?.amountCents).toBe(4500);
  });
});
