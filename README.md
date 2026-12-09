# Smart Desk server

This folder contains the server and dashboard files for Render.

Run the server with: python server.py

The server needs DESK_HOST set to 0.0.0.0 and separate dashboard and device tokens in its environment settings. Render sets the port.

Stored readings can be lost when a free Render service restarts or sleeps. Do not put tokens or Wi-Fi passwords in this folder.
