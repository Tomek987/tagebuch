# Tagebuch

Sprachtagebuch als installierbare Web-App. Kein Server, kein Konto, kein Build-Schritt.

- Aufnahmen und Texte: AES-256-GCM, Schlüssel per PBKDF2 aus dem sechsstelligen Code, gespeichert in IndexedDB. Ein kurzer Code schützt vor neugierigen Blicken, aber nicht gegen jemanden, der den Gerätespeicher auslesen kann.
- Sicherungen: eigener Schlüssel und eigenes Passwort je Datei
- Transkription: Whisper im Browser (`worker.js`). Das Modell kommt einmalig von huggingface.co und bleibt im Cache.
- Offline: `sw.js`. Nach jeder Änderung an den Dateien dort `VERSION` erhöhen.

Online: https://tomek987.github.io/tagebuch/

Lokal starten: einmal `sh vendor/fetch.sh` (lädt die Bibliothek von npm), dann `python3 -m http.server 8000` und http://localhost:8000 öffnen.
Auf dem Handy braucht die App eine https-Adresse (z. B. Netlify, GitHub Pages). Der Host erhält nur die leere App, nie Einträge.
