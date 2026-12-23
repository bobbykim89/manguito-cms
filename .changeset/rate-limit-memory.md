---
'@bobbykim/manguito-cms-api': patch
---

The public list rate limiter and the login rate limiter now forget a client once its last request has left the window. Before, each kept an entry for every client IP (or IP and email pair) it had ever seen, so a long-running server's memory grew with every new client. Each now holds at most as many clients as its global ceiling allows in one window. The limits themselves are unchanged.
