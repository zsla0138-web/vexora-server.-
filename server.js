
const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const AGNES_URL = "https://apihub.agnes-ai.com";
const MODEL = "agnes-video-2.5-flash";

app.get("/api/status", (req, res) => {
  res.json({
    server: "online",
    agnes: process.env.AGNES_API_KEY ? "configured" : "missing",
    model: MODEL
  });
});

// Запуск генерации
app.post("/api/generate", async (req, res) => {
  try {
    const key = process.env.AGNES_API_KEY;

    if (!key) {
      return res.status(500).json({
        error: "Agnes API key is missing on server."
      });
    }

    const { prompt, duration } = req.body;

    if (!prompt || typeof prompt !== "string") {
      return res.status(400).json({
        error: "Please enter a video description."
      });
    }

    const seconds = Number(duration || 5);

    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 12) {
      return res.status(400).json({
        error: "Agnes Flash supports videos from 4 to 12 seconds."
      });
    }

    const response = await fetch(`${AGNES_URL}/v1/videos`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: MODEL,
        prompt: prompt.slice(0, 1200),
        mode: "text",
        seconds: String(seconds),
        size: "720P",
        aspect_ratio: "16:9",
        n: 1
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data.error?.message || data.message || "Agnes API error",
        details: data
      });
    }

    const videoId = data.video_id || data.id || data.task_id;

    if (!videoId) {
      return res.status(502).json({
        error: "Agnes did not return a video ID.",
        details: data
      });
    }

    res.status(202).json({
      status: "queued",
      videoId,
      model: MODEL
    });

  } catch (error) {
    console.error("Agnes generation error:", error);
    res.status(500).json({
      error: "Could not connect to Agnes API."
    });
  }
});

// Проверка готовности видео
app.get("/api/video/:videoId", async (req, res) => {
  try {
    const key = process.env.AGNES_API_KEY;

    if (!key) {
      return res.status(500).json({
        error: "Agnes API key is missing."
      });
    }

    const videoId = req.params.videoId;

    const url = new URL(`${AGNES_URL}/agnesapi`);
    url.searchParams.set("video_id", videoId);
    url.searchParams.set("model_name", MODEL);

    const response = await fetch(url, {
      headers: {
        "Authorization": `Bearer ${key}`
      }
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data.error?.message || data.message || "Status check failed."
      });
    }

    const videoUrl = data.url || data.metadata?.url || null;

    res.json({
      status: data.status || "processing",
      progress: data.progress || 0,
      videoUrl,
      error: data.error || null
    });

  } catch (error) {
    console.error("Agnes status error:", error);
    res.status(500).json({
      error: "Could not check video status."
    });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`VEXORA server running on port ${PORT}`);
});
