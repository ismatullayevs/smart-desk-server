# Smart Desk Render deployment

This folder contains only the dashboard server and static files. It contains no firmware configuration or Wi-Fi credentials.

Render Web Service settings: runtime Python; build command `python -m compileall -q .`; start command `python server.py`; environment variables `DESK_HOST=0.0.0.0`, `DESK_DASHBOARD_TOKEN` and `DESK_DEVICE_TOKEN` (two independent secret random values). Render sets PORT. No external Python packages are required.

Free Render service storage is ephemeral; SQLite data can be lost on restart, redeploy or sleep. This prototype lacks production hardening. Hardware and HTTPS connectivity must be validated separately.
