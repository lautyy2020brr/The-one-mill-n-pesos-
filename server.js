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
      return res.status(400).json({ error: "Tamaño no permitido" });
    }

    const overlap = await pool.query(
      "SELECT area_ocupada($1, $2, $3, $4) AS ocupado",
      [x, y, ancho, alto]
    );

    if (overlap.rows[0].ocupado) {
      return res.status(409).json({ error: "Espacio ocupado" });
    }

    const preferencia = new Preference(mp);
    const result = await preferencia.create({
      body: {
        items: [
          {
            title: titulo,
            unit_price: pixeles,
            quantity: 1,
            currency_id: "ARS",
          },
        ],
        back_urls: {
          success: "https://the-one-millon-pesos.onrender.com/",
          failure: "https://the-one-millon-pesos.onrender.com/",
          pending: "https://the-one-millon-pesos.onrender.com/",
        },
        auto_return: "approved",
        external_reference: JSON.stringify({
          x,
          y,
          ancho,
          alto,
          titulo,
          url,
          imagen_url,
          email,
        }),
      },
    });

    res.json({ id: result.id });
  } catch (err) {
    console.error("Error POST /api/preferencia:", err);
    res.status(500).json({ error: "Error al crear preferencia" });
  }
});

app.post("/api/webhook", async (req, res) => {
  try {
    const id = req.query.id || req.body?.data?.id;
