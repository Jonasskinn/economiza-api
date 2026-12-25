# Economiza API

Cache, fila e teto diário para quem usa APIs pagas ou com limite.

## Como usar
Envie para a URL de Standby, com o seu token da Apify:

POST /call
{ "url": "https://api.exemplo.com/dados", "method": "GET",
  "headers": { "authorization": "Bearer CHAVE_DA_OUTRA_API" },
  "cacheSeconds": 300, "perMinute": 20, "perDay": 500 }

GET /stats mostra chamadas enviadas, economizadas e a economia em %.

Cabeçalho x-cache: MISS (chamou a API), HIT (cache), JUNTO (pedidos iguais simultâneos),
ANTIGO (falha ou limite; resposta guardada com até 24 h).

Cobrança: evento "chamada" a cada resposta bem-sucedida de /call, inclusive as do cache.
Cache e contadores zeram quando o servidor reinicia.
