# PFS — Personal Finance System (V2.0)

Controle financeiro pessoal com foco em cartão de crédito: fatura, teto por fatura, simulador "Posso comprar?", contas fixas e previsão de 12 meses.

## Segurança
- Cada pessoa tem login próprio (Supabase Auth) e uma **senha do cofre** separada.
- Os dados são compactados e criptografados **no aparelho** (AES-256-GCM, chave PBKDF2-SHA256 com 600 mil iterações) antes de irem para a nuvem. O servidor guarda só texto ilegível.
- Enquanto o app está aberto, os dados ficam só na memória. A cópia no aparelho também é criptografada.
- Row Level Security: cada usuário só acessa a própria linha da tabela `vaults`.
- Esqueceu a senha do cofre? Só o backup JSON (aba Backup) recupera os dados.

## Estrutura
- `index.html`, `css/`, `js/app.js`: o app (V1.7 adaptado).
- `js/cloud.js`: login, cofre criptografado e sincronização entre aparelhos.
- `supabase/schema.sql`: tabela e regras de acesso. Rode uma vez no SQL Editor do Supabase.
- `sw.js`, `manifest.webmanifest`, `icons/`: instalável no celular (PWA).
- `vendor/`: biblioteca do Supabase (versão fixa).
