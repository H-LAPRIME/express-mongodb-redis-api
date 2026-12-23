require("dotenv").config();

const express = require("express");
const { MongoClient } = require("mongodb");
const { createClient } = require("redis");
const { performance } = require("node:perf_hooks");

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
const MONGODB_DB = process.env.MONGODB_DB || "products_api";
const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6379";
const CACHE_TTL_SECONDS = Number(process.env.CACHE_TTL_SECONDS || 60);

const mongoClient = new MongoClient(MONGODB_URI);
const redisClient = createClient({ url: REDIS_URL });
redisClient.on("error", (error) => console.error("Redis error:", error));

let productsCollection;

async function connectServices() {
  await mongoClient.connect();
  productsCollection = mongoClient.db(MONGODB_DB).collection("products");
  await productsCollection.createIndex({ id: 1 }, { unique: true });

  await redisClient.connect();
  console.log("Connected to MongoDB and Redis");
}

app.get("/", (req, res) => {
  res.json({
    message: "Products API is running",
    endpoints: {
      seed: "GET /seed/products",
      products: "GET /products?limit=10&skip=0"
    }
  });
});

// Fetch the DummyJSON catalogue and insert only product IDs not already stored.
app.get("/seed/products", async (req, res, next) => {
  try {
    const response = await fetch("https://dummyjson.com/products?limit=0");
    if (!response.ok) {
      throw new Error(`DummyJSON returned HTTP ${response.status}`);
    }

    const payload = await response.json();
    const products = payload.products || [];
    if (products.length === 0) {
      return res.status(502).json({ message: "No products received from DummyJSON" });
    }

    const operations = products.map((product) => ({
      updateOne: {
        filter: { id: product.id },
        update: { $setOnInsert: product },
        upsert: true
      }
    }));

    const result = await productsCollection.bulkWrite(operations, { ordered: false });

    // Remove cached product pages so the next request reads current database data.
    const keys = await redisClient.keys("cache:/products*");
    if (keys.length) await redisClient.del(keys);

    res.json({
      message: "Products seeded successfully",
      received: products.length,
      inserted: result.upsertedCount,
      alreadyExisted: products.length - result.upsertedCount
    });
  } catch (error) {
    next(error);
  }
});

// Redis cache keys include the query string, so each pagination URL is cached separately.
app.get("/products", async (req, res, next) => {
  const startedAt = performance.now();

  try {
    const limit = req.query.limit === undefined ? 10 : Number(req.query.limit);
    const skip = req.query.skip === undefined ? 0 : Number(req.query.skip);

    if (!Number.isInteger(limit) || limit < 1 || limit > 1000 ||
        !Number.isInteger(skip) || skip < 0) {
      return res.status(400).json({
        message: "limit must be an integer from 1 to 1000 and skip must be a non-negative integer"
      });
    }

    const cacheKey = `cache:${req.originalUrl}`;
    const cached = await redisClient.get(cacheKey);

    if (cached !== null) {
      const data = JSON.parse(cached);
      return res.json({
        ...data,
        cache: "HIT",
        duration: Number((performance.now() - startedAt).toFixed(2))
      });
    }

    const [products, total] = await Promise.all([
      productsCollection.find({}, { projection: { _id: 0 } })
        .sort({ id: 1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      productsCollection.countDocuments()
    ]);

    const data = { products, total, limit, skip };
    await redisClient.set(cacheKey, JSON.stringify(data), {
      EX: CACHE_TTL_SECONDS
    });

    res.json({
      ...data,
      cache: "MISS",
      duration: Number((performance.now() - startedAt).toFixed(2))
    });
  } catch (error) {
    next(error);
  }
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({ message: "Internal server error" });
});

async function start() {
  try {
    await connectServices();
    app.listen(PORT, () => console.log(`API listening on port ${PORT}`));
  } catch (error) {
    console.error("Startup failed:", error);
    process.exit(1);
  }
}

async function shutdown() {
  try {
    if (redisClient.isOpen) await redisClient.quit();
    await mongoClient.close();
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

start();
