const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { v4: uuidv4 } = require("uuid");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));
app.use(express.json());

const MAX_TIMERS = 6;
let timers = {};

function calculateRemaining(timer) {
    if (timer.status !== "running" && timer.status !== "overtime") {
        return timer.remaining;
    }

    const now = Date.now();
    const elapsed = Math.floor((now - timer.startedAt) / 1000);

    const remaining = timer.remaining - elapsed;

    // If crossed zero and not yet marked overtime
    if (remaining <= 0 && timer.status === "running") {
        timer.status = "overtime";
        timer.overtime = true;
    }

    return remaining;
}

setInterval(() => {
    Object.values(timers).forEach(timer => {
        if (timer.status === "running" || timer.status === "overtime") {
            const remaining = calculateRemaining(timer);
            io.to(timer.id).emit("tick", { ...timer, remaining });
        }
    });
}, 1000);

// Create Timer
app.post("/create-timer", (req, res) => {
    if (Object.keys(timers).length >= MAX_TIMERS) {
        return res.status(400).json({ error: "Max 6 timers allowed" });
    }

    const { title, logoUrl, duration } = req.body;

    const id = uuidv4();

    timers[id] = {
        id,
        title,
        logoUrl,
        duration,
        remaining: duration,
        status: "stopped",
        startedAt: null,
        overtime: false
    };

    res.json(timers[id]);
});

io.on("connection", socket => {

    socket.on("joinTimer", timerId => {
        socket.join(timerId);
        if (timers[timerId]) {
            socket.emit("sync", timers[timerId]);
        }
    });

    socket.on("startTimer", id => {
        const timer = timers[id];
        if (!timer || timer.status === "running") return;

        timer.startedAt = Date.now();
        timer.status = "running";
        io.to(id).emit("sync", timer);
    });

    socket.on("stopTimer", id => {
        const timer = timers[id];
        if (!timer || (timer.status !== "running" && timer.status !== "overtime")) return;

        timer.remaining = calculateRemaining(timer);
        timer.status = "stopped";
        timer.startedAt = null;

        io.to(id).emit("sync", timer);
    });

    socket.on("resetTimer", id => {
        const timer = timers[id];
        if (!timer) return;

        timer.remaining = timer.duration;
        timer.status = "stopped";
        timer.startedAt = null;
        timer.overtime = false;

        io.to(id).emit("sync", timer);
    });

    socket.on("setTimer", ({ id, minutes, seconds }) => {
        const timer = timers[id];
        if (!timer) return;

        const totalSeconds = (parseInt(minutes) || 0) * 60 + (parseInt(seconds) || 0);

        // Prevent invalid values
        if (totalSeconds <= 0) return;

        // Reset timer safely
        timer.duration = totalSeconds;
        timer.remaining = totalSeconds;
        timer.status = "stopped";
        timer.startedAt = null;
        timer.overtime = false;

        io.to(id).emit("sync", timer);
    });

    socket.on("deleteTimer", (id) => {
        const timer = timers[id];
        if (!timer) return;

        // Notify all clients in that room
        io.to(id).emit("timerDeleted");

        // Force disconnect sockets in that room
        const room = io.sockets.adapter.rooms.get(id);
        if (room) {
            room.forEach(socketId => {
                const clientSocket = io.sockets.sockets.get(socketId);
                if (clientSocket) {
                    clientSocket.leave(id);
                }
            });
        }

        // Remove from memory
        delete timers[id];
    });

    socket.on("updateTimerMeta", ({ id, title, logoUrl }) => {
        const timer = timers[id];
        if (!timer) return;

        if (typeof title === "string" && title.trim() !== "") {
            timer.title = title.trim();
        }

        if (typeof logoUrl === "string" && logoUrl.trim() !== "") {
            timer.logoUrl = logoUrl.trim();
        }

        // Sync to all viewers
        io.to(id).emit("sync", timer);
    });

    socket.on("startAllTimers", () => {
        Object.values(timers).forEach(timer => {
            if (timer.status === "stopped") {
                timer.startedAt = Date.now();
                timer.status = "running";
                io.to(timer.id).emit("sync", timer);
            }
        });
    });

    socket.on("stopAllTimers", () => {
        Object.values(timers).forEach(timer => {
            if (timer.status === "running" || timer.status === "overtime") {
                timer.remaining = calculateRemaining(timer);
                timer.status = "stopped";
                timer.startedAt = null;
                io.to(timer.id).emit("sync", timer);
            }
        });
    });

    socket.on("resetAllTimers", () => {
        Object.values(timers).forEach(timer => {
            timer.remaining = timer.duration;
            timer.status = "stopped";
            timer.startedAt = null;
            timer.overtime = false;
            io.to(timer.id).emit("sync", timer);
        });
    });
});

server.listen(3000, () => console.log("Server running on port 3000"));