import express from 'express' ;
import { createRemoteJWKSet, jwtVerify } from "jose";

import 'dotenv/config' ;
import { MongoClient } from 'mongodb';

const app = express() ;
const port = 8000 ;

const client = new MongoClient(process.env.MONGODB_URI);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const mongoClient = await connectToMongoDB() ;
const db = mongoClient.db("ReLoop") ;
const collection = db.collection("") ;


// JWt middleware for token verification
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const token = authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const JWKS = createRemoteJWKSet(
    new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
  );

  try {
    const { payload } = await jwtVerify(token, JWKS);

    next();
  } catch (error) {
    return res.status(500).send({ msg: "Server Error!" });
  }
};

// ---------------- Admin Middleware ----------------

const verifyAdmin = async (req, res, next) => {

  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const token = authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const JWKS = createRemoteJWKSet(
    new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
  );

  try {
    const { payload } = await jwtVerify(token, JWKS);

    // শুধুমাত্র admin রোল থাকলে অনুমতি
    if (payload.role !== "admin") {
      return res.status(403).send({
        msg: "You are not admin. Access denied!",
      });
    }

    req.user = payload;
    next();

  } catch (error) {
    return res.status(500).send({ msg: "Server Error!" });
  }
};

app.get("/admin/groups", verifyAdmin, async (req, res) => {
  // Admin-only API logic
});


app.get('/', (req, res) => {
    res.send("Port is running fine!")
})

app.post('/add', async(req, res) => {
    const data = req.body ;
    const result = await collection.insertOne(data) ;
    res.send(result) ;
})

app.listen(port, (req, res) => {
    console.log("Khaliluzzaman's heart has stopped working") ;
})
