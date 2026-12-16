# discord-port-webhook

Acompanha repos do GitHub e de sites Forgejo/Gitea (Codeberg, GTAHub) e posta no Discord quando sai release nova.

1. Salve a URL do webhook do Discord no secret `DISCORD_WEBHOOK_URL` (Settings → Secrets and variables → Actions).
2. Coloque os repos em `repos.txt`, um por linha: `dono/repo` para o GitHub ou o link completo para qualquer site.
3. Para testar: aba Actions → Checar releases → Run workflow, com a opção de teste marcada.

Para forçar o envio da última release de cada repo, use o mesmo botão com a opção "Enviar a última release de cada repo".

Ele roda a cada 30 minutos. Quando um repo entra na lista, só as releases publicadas dali em diante são postadas. Repos que não publicam releases são acompanhados pelas tags.

O `state.json` é mantido pelo workflow; não precisa editar.
