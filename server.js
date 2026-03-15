const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { v4: uuidv4 } = require("uuid");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const configPath = path.join(__dirname, "config.json");
const upload = multer({ dest: "uploads/" });
const session = require("express-session");
const accConfig = fs.readFileSync("account.config", "utf8");
const ADMIN_USERNAME = accConfig.match(/username=(.*)/)[1].trim();
const ADMIN_PASSWORD = accConfig.match(/password=(.*)/)[1].trim();

app.use(express.static("public"));
app.use(express.urlencoded({ extended: true })); // parses form data
app.use(express.json());

app.use(session({
    secret: "timer-secret",    // change to any secret
    resave: false,
    saveUninitialized: false
}));

const MAX_TIMERS = 6;
let timers = {};

function broadcastTimerUpdate(timer) {
    io.emit("timerUpdated", {
        ...timer,
        remaining: calculateRemaining(timer)
    });
}

function broadcastTimerCreated(timer) {
    io.emit("timerCreated", timer);
}

function broadcastTimerDeleted(id) {
    io.emit("timerDeletedGlobal", id);
}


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

            io.emit("timerTickGlobal", {
                id: timer.id,
                remaining,
                status: timer.status
            });
            broadcastTimerUpdate(timer);
        }
    });
}, 1000);

// login
app.get("/login", (req, res) => {
    if (req.session.loggedIn) return res.redirect("/index.html");
    res.sendFile(path.join(__dirname, "public/login.html"));
});

app.post("/login", (req, res) => {

    const { username, password } = req.body;

    const creds = getCredentials();

    if (username === creds.username && password === creds.password) {
        req.session.loggedIn = true;
        return res.redirect("/index.html");
    }

    res.send("Invalid login");

});


app.get("/logout", (req, res) => {
    req.session.destroy(() => {
        res.redirect("/login");
    });
});

function requireLogin(req, res, next) {
    if (!req.session.loggedIn) return res.redirect("/login");
    next();
}

// Protect index.html and root
app.get("/index.html", requireLogin, (req, res) => {
    res.sendFile(path.join(__dirname, "private/index.html")); // <-- private folder
});

app.get("/", requireLogin, (req, res) => {
    res.sendFile(path.join(__dirname, "private/index.html")); // <-- root redirect
});

function getCredentials() {

    const accConfig = fs.readFileSync("account.config", "utf8");

    const username = accConfig.match(/username=(.*)/)[1].trim();
    const password = accConfig.match(/password=(.*)/)[1].trim();

    return { username, password };
}


// Change credentials page
app.get("/change-credentials", requireLogin, (req, res) => {
    res.sendFile(path.join(__dirname, "private/change-credentials.html"));
});

// Handle credential update
app.post("/change-credentials", requireLogin, (req, res) => {

    const { username, password } = req.body;

    const newConfig =
`username=${username.trim()}
password=${password.trim()}
`;

    fs.writeFileSync("account.config", newConfig);

     // logout user after changing credentials
    req.session.destroy(() => {
        res.redirect("/login");
    });

});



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

    broadcastTimerCreated(timers[id]);
    res.json(timers[id]);
});

// upload
app.post("/upload-background-page", upload.single("background"), (req, res) => {

    const ext = path.extname(req.file.originalname) || ".jpg";
    const fileName = `page_${Date.now()}${ext}`;

    const imgDir = path.join(__dirname, "public/img");

    if (!fs.existsSync(imgDir)) {
        fs.mkdirSync(imgDir, { recursive: true });
    }

    const newPath = path.join(imgDir, fileName);

    fs.renameSync(req.file.path, newPath);

    // read config
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

    // save filename
    config.pageBackground = fileName;

    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

    res.json({
        success: true,
        file: fileName
    });

});

// timer background
app.get("/timer-background", (req, res) => {

    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

    res.json({
        background: config.timerBackground || null
    });

});

app.post("/upload-timer-background", upload.single("background"), (req, res) => {

    const ext = path.extname(req.file.originalname) || ".jpg";
    const fileName = `timer_${Date.now()}${ext}`;

    const imgDir = path.join(__dirname, "public/img");

    if (!fs.existsSync(imgDir)) {
        fs.mkdirSync(imgDir, { recursive: true });
    }

    const newPath = path.join(imgDir, fileName);

    fs.renameSync(req.file.path, newPath);

    // read config
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

    // save filename
    config.timerBackground = fileName;

    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

    res.json({
        success: true,
        file: fileName
    });

});

app.get("/page-background", (req, res) => {

    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

    res.json({
        background: config.pageBackground || null
    });

});

// upload logo
app.post("/upload-logo/:id", upload.single("logo"), (req, res) => {

    const id = req.params.id;

    if (!timers[id]) {
        return res.status(404).json({ error: "Timer not found" });
    }

    const logoDir = path.join(__dirname, "public/img/logos");

    if (!fs.existsSync(logoDir)) {
        fs.mkdirSync(logoDir, { recursive: true });
    }

    const newPath = path.join(logoDir, `${id}.jpg`);

    fs.renameSync(req.file.path, newPath);

    const logoUrl = `/img/logos/${id}.jpg`;

    timers[id].logoUrl = logoUrl;

    broadcastTimerUpdate(timers[id]);

    res.json({
        success: true,
        logoUrl
    });
});

app.get("/projection-title", (req, res) => {

    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

    res.json({
        title: config.projectionTitle
    });

});

app.post("/projection-title", (req, res) => {

    const { title } = req.body;

    if (!title || title.trim() === "") {
        return res.status(400).json({ error: "Invalid title" });
    }

    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

    config.projectionTitle = title.trim();

    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

    res.json({ success: true });

});

io.on("connection", socket => {

    socket.emit("allTimers", Object.values(timers).map(t => ({
        ...t,
        remaining: calculateRemaining(t)
    })));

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
        broadcastTimerUpdate(timer);
    });

    socket.on("stopTimer", id => {
        const timer = timers[id];
        if (!timer || (timer.status !== "running" && timer.status !== "overtime")) return;

        timer.remaining = calculateRemaining(timer);
        timer.status = "stopped";
        timer.startedAt = null;

        io.to(id).emit("sync", timer);
        broadcastTimerUpdate(timer);
    });

    socket.on("resetTimer", id => {
        const timer = timers[id];
        if (!timer) return;

        timer.remaining = timer.duration;
        timer.status = "stopped";
        timer.startedAt = null;
        timer.overtime = false;

        io.to(id).emit("sync", timer);
        broadcastTimerUpdate(timer);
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
        broadcastTimerUpdate(timer);
    });

    socket.on("deleteTimer", (id) => {
        const timer = timers[id];
        if (!timer) return;

        io.to(id).emit("timerDeleted");

        delete timers[id];

        broadcastTimerDeleted(id);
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
        broadcastTimerUpdate(timer);
    });

    socket.on("startAllTimers", () => {
        Object.values(timers).forEach(timer => {
            if (timer.status === "stopped") {
                timer.startedAt = Date.now();
                timer.status = "running";
                io.to(timer.id).emit("sync", timer);
                broadcastTimerUpdate(timer);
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
                broadcastTimerUpdate(timer);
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
            broadcastTimerUpdate(timer);
        });
    });
});

function broadcastTimerUpdate(timer) {
    io.emit("timerUpdated", {
        ...timer,
        remaining: calculateRemaining(timer)
    });
}

function broadcastTimerCreated(timer) {
    io.emit("timerCreated", timer);
}

function broadcastTimerDeleted(id) {
    io.emit("timerDeletedGlobal", id);
}
server.listen(3000, () => console.log("Server running on port 3000"));