# OrganizzaFoto

Programma gratuito per Windows 10 e 11 (64 bit) che organizza le foto in
cartelle per **anno, data e luogo**, copiandole senza mai modificarle.

## Scarica e installa

Vai nella pagina **Releases** di questo repository e scarica
`OrganizzaFoto-Setup-x.y.z.exe`, poi aprilo e segui la procedura guidata:
troverai l'icona sul desktop e nel menu Start.

> Gli aggiornamenti sono automatici: all'avvio il programma controlla se
> esiste una nuova versione e chiede se vuoi installarla.

## Come si usa

1. **Trascina** nella finestra foto o intere cartelle
   (JPG, PNG, HEIC, TIFF, RAW come ARW/CR2/NEF/DNG), oppure usa i pulsanti
   «Scegli foto…» / «Scegli cartelle…».
2. Scegli la **cartella di destinazione** e, se vuoi, scrivi un **nome evento**
   (es. «Vacanza a Roma»).
3. Data e **posizione GPS** vengono letti dai dati EXIF delle foto; il luogo
   è ricavato **anche senza internet** dal database GeoNames incluso.
   Se una foto non ha il GPS, seleziona più foto insieme e assegna loro un
   luogo a mano.
4. Premi **«Anteprima delle cartelle»** per vedere in anticipo dove andrà
   ogni foto. Puoi correggere il nome di ogni evento. Il pulsante
   «Annulla» non copia nulla.
5. Premi **«Conferma: copia le foto»**: le foto vengono **copiate** (mai
   spostate), le date dei file e i metadati restano identici e **ogni copia
   viene verificata** (dimensione + impronta). I duplicati — anche rispetto
   alle foto già organizzate — vengono saltati.

### Riorganizza archivio (scheda 2)

Per un hard disk con molte foto già divise in cartelle (telefono + macchina
fotografica): scegli la cartella degli originali e quella della copia,
poi «Analizza l'archivio». Gli originali vengono solo letti, mai modificati.
Le foto senza GPS vengono collocate confrontandole per data e ora con le
foto con GPS, col nome della cartella e con un riconoscimento visivo
locale (nessuna foto viene caricata online). Se l'orologio della macchina
sembra sbagliato, il programma propone lo scarto trovato e chiede conferma:
la correzione vale solo per l'ordinamento. Se la confidenza non basta,
la foto va in «Da controllare» (con motivo e percentuale mostrati).

Struttura risultante: dalla cartella «New York» nascono
«New York 2026/New York» e «New York 2026/Boston» (l'anno viene dalle foto;
con un solo luogo non ci sono sottocartelle). In anteprima puoi rinominare
le cartelle, trascinare foto da una all'altra e assegnare un luogo a più
foto insieme. La copia controlla prima lo spazio libero, mostra
l'avanzamento, si può interrompere e **riprendere**, e verifica ogni file.

### Galleria (scheda 3)

Mostra la copia riorganizzata con la stessa struttura del disco,
miniature in cache (veloce anche con migliaia di foto, RAW e HEIC
inclusi quando il PC li sa leggere). Clicca una foto per aprirla a schermo
intero (frecce ←/→), con data, luogo, dispositivo e altri dati.
Cerca per luogo, anno o nome, apri la cartella in Esplora file e correggi
luogo/sposta la copia dalla galleria (mai l'originale). L'archivio viene
ritrovato anche se il disco viene ricollegato con un'altra lettera.

Le cartelle create hanno forma:

```
2024/2024-08-10 - Roma, Italia - Vacanza/<le tue foto>
```

Nella **Galleria** puoi anche cercare per luogo, anno e nome, vedere la
**mappa** dei luoghi, **verificare** che le copie corrispondano agli
originali, **trovare i duplicati** esatti ed **esportare l'elenco** in CSV.
(La vecchia scheda «Libreria» è stata rimossa perché la Galleria fa tutto.)

Le foto e i dati personali non vengono mai caricati su GitHub: il repository
contiene solo il programma.

## Crediti

- Database dei luoghi: [GeoNames](https://www.geonames.org) (CC BY 4.0)
- Mappa: © OpenStreetMap (solo per le immagini della mappa, con connessione)
- Librerie: Electron, electron-builder, electron-updater, exifr, Leaflet

---

## Per chi sviluppa

```powershell
npm install          # una sola volta
npm test             # test automatici (copie verificate, EXIF, GeoNames)
npm start            # avvio in modalità sviluppo
npm run build        # crea l'installer in release/
```

Il database geografico (`resources/geonames.json.gz`) si rigenera con
`npm run prepare-geonames` (scarica GeoNames cities1000) e l'icona con
`python scripts/make-icon.py`.

### Pubblicare una nuova versione

1. Aumenta `version` in `package.json` (es. `1.0.1`).
2. Commit e tag `v1.0.1`, poi `git push origin main --tags`.
3. GitHub Actions compila l'installer e lo pubblica nella Release
   (con `latest.yml` per gli aggiornamenti automatici).

Struttura: `main.js` (finestra e operazioni sui file), `preload.js`
(ponte sicuro), `lib/` (regole cartelle, GeoNames, EXIF, copie verificate),
`renderer/` (interfaccia in italiano).
