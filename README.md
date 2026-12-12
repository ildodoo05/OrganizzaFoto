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

Le cartelle create hanno forma:

```
2024/2024-08-10 - Roma, Italia - Vacanza/<le tue foto>
```

Nella scheda **«Libreria, ricerca e mappa»** puoi cercare le foto già
organizzate per luogo, data e nome, e vedere la **mappa** dei luoghi.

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
