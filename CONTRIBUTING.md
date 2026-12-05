# Como contribuir

Obrigado pelo interesse! Este é um projeto de estudo, então sugestões e correções são bem-vindas.

## Rodando localmente

```bash
npm install
cp .env.example .env     # no Windows: copy .env.example .env
npm run seed             # base de demonstração fictícia
npm run check            # lint + formatação + testes
```

## Antes de abrir um Pull Request

1. Crie uma branch a partir da `main`.
2. Rode `npm run check`: o CI roda os mesmos passos.
3. Escreva commits curtos no formato `tipo: descrição` (`feat`, `fix`, `docs`, `chore`, `test`, `style`, `ci`).
4. Inclua teste para o que mudou, quando houver comportamento novo.

## Regras importantes

- **Nunca** envie `.env`, a pasta `data/`, segredos ou dados reais de clientes.
- Os testes sobem um servidor próprio com banco temporário: não dependem da sua base local.
- Use `npm run format` antes de commitar.
