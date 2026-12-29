import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import pg from "pg";
import { MercadoPagoConfig, Preference } from "mercadopago";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const mp = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN || "",
});

app.get("/api/bloques", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM bloques WHERE estado = 'approved' ORDER BY id DESC"
    );
    res.json(rows);
  } catch (err) {
    console.error("Error GET /api/bloques:", err);
    res.status(500).json({ error: "Error consultando bloques" });
  }
});

app.post("/api/preferencia", async (req, res) => {
  try {
    const { x, y, ancho, alto, titulo, url, imagen_url, email } = req.body;
    const pixeles = Number(ancho) * Number(alto);

    if (![10, 20, 50].includes(Number(ancho)) || Number(ancho) !== Number(alto)) {
      return res.status(400).json({ error: "Tamaño inválido (10x10, 20x20 o 50x50)" });
    }

    const overlap = await pool.query(
      "SELECT area_ocupada($1, $2, $3, $4) AS ocupado",
      [x, y, ancho, alto]
    );
    if (overlap.rows[0]?.ocupado) {
      return res.status(409).json({ error: "Zona ya ocupada o reservada" });
    }

    const insert = await pool.query(
      `INSERT INTO bloques (x, y, ancho, alto, precio, titulo, url, imagen_url, email, estado)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending_payment')
       RETURNING *`,
      [x, y, ancho, alto, pixeles, titulo || "", url || "", imagen_url || "", email || ""]
    );
    const bloque = insert.rows[0];

    const preference = new Preference(mp);
    const result = await preference.create({
      body: {
        items: [
          {
            id: String(bloque.id),
            title: `Bloque ${ancho}x${alto} (${pixeles} píxeles)`,
            quantity: 1,
            unit_price: pixeles,
            currency_id: "ARS",
          },
        ],
        external_reference: String(bloque.id),
        notification_url: `${process.env.BASE_URL}/api/webhook/mercadopago`,
        back_urls: {
          success: `${process.env.FRONTEND_URL}?pago=ok`,
          failure: `${process.env.FRONTEND_URL}?pago=error`,
          pending: `${process.env.FRONTEND_URL}?pago=pendiente`,
        },
        auto_return: "approved",
      },
    });

    res.json({ id: bloque.id, init_point: result.init_point });
  } catch (err) {
    console.error("Error POST /api/preferencia:", err);
    res.status(500).json({ error: "No se pudo crear la preferencia" });
  }
});

app.post("/api/webhook/mercadopago", async (req, res) => {
  try {
    const paymentId = req.body?.data?.id || req.query?.["data.id"];
    if (!paymentId) return res.sendStatus(200);

    const response = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}` },
    });
    if (!response.ok) return res.sendStatus(200);

    const payment = await response.json();
    const bloqueId = payment.external_reference;
    if (payment.status === "approved" && bloqueId) {
      await pool.query(
        "UPDATE bloques SET estado = 'pending_review' WHERE id = $1 AND estado = 'pending_payment'",
        [bloqueId]
      );
    }
    res.sendStatus(200);
  } catch (err) {
    console.error("Error webhook MP:", err);
    res.sendStatus(200);
  }
});

app.get("/api/admin/pendientes", async (req, res) => {
  if (req.headers["x-admin-token"] !== process.env.ADMIN_TOKEN) {
    return res.status(401).json({ error: "No autorizado" });
  }
  const { rows } = await pool.query(
    "SELECT * FROM bloques WHERE estado = 'pending_review' ORDER BY id ASC"
  );
  res.json(rows);
});

app.post("/api/admin/moderar/:id", async (req, res) => {
  if (req.headers["x-admin-token"] !== process.env.ADMIN_TOKEN) {
    return res.status(401).json({ error: "No autorizado" });
  }
  const { accion } = req.body;
  const nuevoEstado = accion === "approve" ? "approved" : "rejected";
  const { rows } = await pool.query(
    "UPDATE bloques SET estado = $1 WHERE id = $2 RETURNING *",
    [nuevoEstado, req.params.id]
  );
  res.json(rows[0] || { error: "No encontrado" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor corriendo en puerto ${PORT}`));
