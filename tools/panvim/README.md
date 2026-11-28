# Mosaico panel for panvim

The twin and the linked member's day as a text panel in a tmux pop-out (panvim).

```
ln -sf "$PWD/tools/panvim/mosaico-panel" ~/.local/bin/mosaico-panel
panvim new mosaico --render 'mosaico-panel > "$PANVIM_OUT"' --title Mosaico --interval 5 --size 70%x70% --commit
cp tools/panvim/config/*.tsv ~/.config/panvim/mosaico/
panvim popup mosaico
```

It reads `GET /api/local/summary` from the web app on this Mac (loopback only, `MOSAICO_LOCAL_TOKEN` in
`web/.env.local`), never the device, so an open panel adds no load to the board. It shows the day of the
member the device is linked to, and no member data while it is unlinked. It prints no token and no address.
