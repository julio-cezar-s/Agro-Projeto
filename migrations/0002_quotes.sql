-- Fase B: cotações do dia (entrada manual pelo painel admin)
-- Uma linha por item (valor mais recente). Pode ser reaplicada sem erro.
CREATE TABLE IF NOT EXISTS quotes (
  item TEXT PRIMARY KEY,          -- chave da lista fixa em src/quotes.js (dolar, boi-gordo, soja, milho, cafe)
  value REAL NOT NULL,
  unit TEXT NOT NULL,             -- R$ | R$/@ | R$/saca | R$/kg
  praca TEXT,                     -- praça ou região (texto livre curto), opcional
  ref_date TEXT NOT NULL,         -- YYYY-MM-DD: data a que a cotação se refere
  source TEXT NOT NULL,           -- fonte informada pelo administrador
  updated INTEGER NOT NULL        -- epoch segundos da última gravação
);
