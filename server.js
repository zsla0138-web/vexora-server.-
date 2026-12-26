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

// Запасной генератор
const MAGIC_URL = "https://api.magichour.ai/v1";
const MAGIC_MODEL = "ltx-2.5";
const MAGIC_PREFIX = "mh_"; // по префиксу видно, чья это задача
const MAGIC_MAX_SECONDS = 10; // ограничение бесплатного тарифа

const isQueueFull = (status, data) =>
  status === 503 && /video[ _]queue[ _](is[ _])?full/i.test(JSON.stringify(data));

function magicError(status) {
  if (status === 401 || status === 403) return "Magic Hour отклонил ключ доступа.";
  if (status === 402) return "На Magic Hour не хватает бесплатных кредитов.";
  if (status === 429) return "Превышен лимит запросов Magic Hour. Попробуйте позже.";
  return "Запасной генератор Magic Hour не смог выполнить запрос.";
}

async function startMagicHour(res, prompt, seconds, fallback = true) {
  const lead = fallback ? "Очередь Agnes заполнена. " : "";
  const key = process.env.MAGIC_HOUR_API_KEY;
  if (!key) {
    return res.status(503).json({ error: lead + "Magic Hour не настроен на сервере." });
  }
  const duration = Math.min(seconds, MAGIC_MAX_SECONDS);
  try {
    // Один запрос без повторов, чтобы не создать лишнюю задачу
    const response = await fetch(`${MAGIC_URL}/text-to-video`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        end_seconds: duration,
        aspect_ratio: "16:9",
        model: MAGIC_MODEL,
        resolution: "480p",
        audio: true,
        style: { prompt: prompt.slice(0, 1200) }
      })
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.id) {
      console.error("Magic Hour create failed:", response.status);
      return res.status(response.ok ? 502 : response.status).json({
        error: lead + magicError(response.status)
      });
    }

    return res.status(202).json({
      status: "queued",
      videoId: MAGIC_PREFIX + data.id,
      provider: "magic_hour",
      model: MAGIC_MODEL,
      duration
    });
  } catch (error) {
    console.error("Magic Hour connection error:", error.name);
    return res.status(502).json({ error: lead + "Связаться с Magic Hour не удалось." });
  }
}

async function checkMagicHour(res, videoId) {
  const key = process.env.MAGIC_HOUR_API_KEY;
  if (!key) return res.status(500).json({ error: "Ключ Magic Hour не настроен на сервере." });

  const id = videoId.startsWith(MAGIC_PREFIX) ? videoId.slice(MAGIC_PREFIX.length) : videoId;
  try {
    const response = await fetch(`${MAGIC_URL}/video-projects/${encodeURIComponent(id)}`, {
      headers: { "Authorization": `Bearer ${key}` }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return res.status(response.status).json({ error: magicError(response.status) });

    const statuses = { queued: "queued", rendering: "processing", complete: "completed", error: "failed", canceled: "failed" };
    const status = statuses[data.status] || "processing";

    res.json({
      status,
      progress: 0,
      videoUrl: status === "completed" ? data.downloads?.[0]?.url || null : null,
      provider: "magic_hour",
      error: status === "failed"
        ? (data.status === "canceled" ? "Magic Hour отменил задачу." : "Magic Hour не смог создать это видео.")
        : null
    });
  } catch (error) {
    console.error("Magic Hour status error:", error.name);
    res.status(502).json({ error: "Не удалось проверить статус в Magic Hour." });
  }
}

app.get("/api/status", (req, res) => {
  res.json({
    server: "online",
    agnes: process.env.AGNES_API_KEY ? "configured" : "missing",
    magicHour: process.env.MAGIC_HOUR_API_KEY ? "configured" : "missing",
    model: MODEL
  });
});

// Запуск генерации
app.post("/api/generate", async (req, res) => {
  try {
    const key = process.env.AGNES_API_KEY;
    const direct = req.body.provider === "magic_hour"; // выбран вручную

    if (!key && !direct) {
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

    if (direct) return startMagicHour(res, prompt, seconds, false);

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

    // Только переполненная очередь переключает на запасной генератор
    if (isQueueFull(response.status, data)) {
      return startMagicHour(res, prompt, seconds);
    }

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
      provider: "agnes",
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
  const { videoId } = req.params;
  if (req.query.provider === "magic_hour" || videoId.startsWith(MAGIC_PREFIX)) {
    return checkMagicHour(res, videoId);
  }

  try {
    const key = process.env.AGNES_API_KEY;

    if (!key) {
      return res.status(500).json({
        error: "Agnes API key is missing."
      });
    }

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
      provider: "agnes",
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
