
const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();

app.use(cors());
app.use(express.json());

app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/api/status", (req, res) => {
  res.json({
    server: "online",
    seedance25: "not_connected",
    seedance20: "not_connected"
  });
});

app.post("/api/generate", (req, res) => {
  res.status(501).json({
    error: "Video generation is not connected yet."
  });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`VEXORA server running on port ${PORT}`);
});

