# Self-hosted Global Market Lab

This branch runs the React client and Bun server in Docker. Use `docker compose up -d --build` for a local deployment and `docker compose logs app` for startup diagnostics. The app applies the migrations under `drizzle/` to its own SQLite database.

Keep deployment secrets and runtime data out of Git. Use `.env.example` for configuration documentation and a Docker volume for SQLite.
