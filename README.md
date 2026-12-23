# Express MongoDB Redis API

A REST API built with Express, MongoDB and Redis.

## Requirements
- Node.js 18+
- MongoDB
- Redis

## Setup

```bash
npm install
copy .env.example .env
npm start
```

Configure the connection values in `.env` before starting the server.

## Endpoints

- `GET /seed/products` — fetch products from DummyJSON and insert only missing product IDs into MongoDB.
- `GET /products?limit=10&skip=0` — retrieve paginated products from MongoDB. Redis caches each URL, and the response includes `cache` (`HIT` or `MISS`) and `duration` in milliseconds.

Cache entries expire after the configured TTL. Seeding clears cached product-list entries.
