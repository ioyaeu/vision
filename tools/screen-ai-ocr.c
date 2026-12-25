// Lit une image (PNG, JPEG…) sur l'entrée standard et écrit le texte reconnu par la bibliothèque
// d'OCR « Screen AI » de Chrome, une ligne par ligne du document.
// macOS seulement pour l'instant (Linux à venir) ; compiler avec « npm run build:screen-ai ».
//
// La bibliothèque et ses modèles appartiennent à Google. Ils ne sont pas distribués par ce projet :
// ce programme les charge depuis le dossier qu'on lui désigne, ou depuis l'endroit où Chrome les a
// téléchargés, dans le profil de l'utilisateur (chrome://components, « Screen AI », « Rechercher
// des mises à jour »).
//
// Dossier du composant : variable VISION_SCREEN_AI_DIR, sinon la version la plus haute sous
// ~/Library/Application Support/Google/Chrome/screen_ai/. Le service résout lui-même le dossier
// (VISION_SCREEN_AI_DIR, puis la copie locale vendor/screen-ai faite par « npm run screen-ai:copy »,
// puis le profil de Chrome : src/providers/screen-ai.ts) et le passe toujours par cette variable ;
// lancé seul, ce programme ne connaît pas le dépôt et ne voit donc pas la copie locale.
//
// --light : modèle léger, plus rapide et moins juste.
// --raw   : fragments dans l'ordre rendu par la bibliothèque, sans recomposition des lignes.
//
// Codes de sortie : 0 texte écrit ; 1 lecture impossible ; 2 option inconnue ; 3 composant introuvable.
//
// Limite connue : la bibliothèque attend un objet C++ (SkBitmap de Skia). Sa disposition en mémoire
// est reproduite ci-dessous telle qu'observée dans les versions 153 du composant ; une version qui
// la changerait ferait échouer la lecture, sans autre effet.
#ifndef __APPLE__
#error "screen-ai-ocr : macOS seulement pour l'instant."
#endif

#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>
#include <dirent.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define NAME "screen-ai-ocr"
#define LIBRARY "libchromescreenai.so"
#define EXIT_FAILED 1
#define EXIT_USAGE 2
#define EXIT_NO_COMPONENT 3
// Garde-fous : une image d'entrée de 512 Mo au plus, 100 000 fragments de texte au plus.
// Comme le service : au plus 256 Mio d'entrée (plafond de VISION_MAX_IMAGE_BYTES) et environ 100 Mpx décodés.
#define MAX_INPUT_BYTES ((size_t)256 * 1024 * 1024)
#define MAX_PIXELS ((size_t)100 * 1000 * 1000)
#define MAX_FRAGMENTS 100000

// --- Disposition en mémoire de SkBitmap, telle que compilée dans la bibliothèque ---
typedef struct {
  void *colorSpace;  // nul : sRGB
  int32_t colorType; // 6 : BGRA 8 bits par composante
  int32_t alphaType; // 2 : alpha prémultiplié
  int32_t width, height;
} ImageInfo;
typedef struct {
  const void *pixels;
  size_t rowBytes;
  ImageInfo info;
} Pixmap;
typedef struct {
  void *pixelRef; // ne doit pas être nul
  Pixmap pixmap;
  uint32_t flags;
  uint8_t reserve[256];
} Bitmap;
// Objet tenu pour un SkPixelRef : une table de fonctions sans effet et les champs lus.
typedef struct {
  void *functions;
  int32_t references, unused;
  int32_t width, height;
  void *pixels;
  size_t rowBytes;
  uint8_t reserve[256];
} PixelRef;
static void no_op(void *self) { (void)self; }

// --- Fonctions exportées par la bibliothèque ---
typedef uint32_t (*FileSizeCallback)(const char *relative);
typedef void (*FileContentCallback)(const char *relative, uint32_t size, char *buffer);
typedef void (*SetFileContentFunctionsFn)(FileSizeCallback, FileContentCallback);
typedef bool (*InitOCRFn)(void);
typedef void (*SetOCRLightModeFn)(bool);
typedef uint32_t (*GetMaxImageDimensionFn)(void);
typedef char *(*PerformOCRFn)(const Bitmap *bitmap, uint32_t *length);
typedef void (*FreeCharArrayFn)(char *);

static char component_dir[PATH_MAX];

static void fail(int code, const char *message) {
  fprintf(stderr, NAME " : %s\n", message);
  exit(code);
}

// --- Fichiers de modèles demandés par la bibliothèque ---
// Elle les nomme par un chemin relatif au dossier du composant. Tout chemin absolu ou contenant
// « .. » est refusé : rien n'est lu hors de ce dossier.
static int model_path(const char *relative, char *out, size_t size) {
  if (!relative || relative[0] == '\0' || relative[0] == '/' || strstr(relative, "..")) return -1;
  int written = snprintf(out, size, "%s/%s", component_dir, relative);
  return written > 0 && (size_t)written < size ? 0 : -1;
}

static uint32_t file_size(const char *relative) {
  char path[PATH_MAX];
  struct stat info;
  if (model_path(relative, path, sizeof path) || stat(path, &info) || !S_ISREG(info.st_mode)) return 0;
  return info.st_size > 0 && info.st_size <= UINT32_MAX ? (uint32_t)info.st_size : 0;
}

static void file_content(const char *relative, uint32_t size, char *buffer) {
  char path[PATH_MAX];
  if (!buffer) return;
  memset(buffer, 0, size); // un fichier raccourci entre-temps ne laisse pas de mémoire non initialisée
  if (model_path(relative, path, sizeof path)) return;
  int descriptor = open(path, O_RDONLY);
  if (descriptor < 0) return;
  uint32_t done = 0;
  while (done < size) {
    ssize_t count = read(descriptor, buffer + done, size - done);
    if (count <= 0) break;
    done += (uint32_t)count;
  }
  close(descriptor);
}

// --- Dossier du composant ---
// Rend un nombre négatif, nul ou positif, comme strcmp, en comparant les versions nombre par nombre
// (« 153.10 » est plus haute que « 153.8 »).
static int compare_versions(const char *a, const char *b) {
  while (*a || *b) {
    char *end_a, *end_b;
    unsigned long left = strtoul(a, &end_a, 10), right = strtoul(b, &end_b, 10);
    if (left != right) return left < right ? -1 : 1;
    if (end_a == a && end_b == b) break; // plus aucun nombre à comparer
    a = *end_a == '.' ? end_a + 1 : end_a;
    b = *end_b == '.' ? end_b + 1 : end_b;
  }
  return 0;
}

static bool is_version(const char *name) {
  if (*name < '0' || *name > '9') return false;
  for (; *name; name++) {
    if ((*name < '0' || *name > '9') && *name != '.') return false;
  }
  return true;
}

static bool has_library(const char *dir) {
  char path[PATH_MAX];
  struct stat info;
  int written = snprintf(path, sizeof path, "%s/" LIBRARY, dir);
  return written > 0 && (size_t)written < sizeof path && stat(path, &info) == 0 && S_ISREG(info.st_mode);
}

static bool find_component(void) {
  const char *chosen = getenv("VISION_SCREEN_AI_DIR");
  if (chosen && *chosen) {
    if (strlen(chosen) >= sizeof component_dir) return false;
    strcpy(component_dir, chosen);
    return has_library(component_dir);
  }
  const char *home = getenv("HOME");
  if (!home || !*home) return false;
  char base[PATH_MAX], best[NAME_MAX + 1] = "", candidate[PATH_MAX];
  if ((size_t)snprintf(base, sizeof base, "%s/Library/Application Support/Google/Chrome/screen_ai", home) >= sizeof base) return false;
  DIR *directory = opendir(base);
  if (!directory) return false;
  struct dirent *entry;
  while ((entry = readdir(directory))) {
    if (!is_version(entry->d_name)) continue;
    if ((size_t)snprintf(candidate, sizeof candidate, "%s/%s", base, entry->d_name) >= sizeof candidate) continue;
    if (!has_library(candidate)) continue; // téléchargement incomplet
    if (!best[0] || compare_versions(entry->d_name, best) > 0) snprintf(best, sizeof best, "%s", entry->d_name);
  }
  closedir(directory);
  if (!best[0]) return false;
  return (size_t)snprintf(component_dir, sizeof component_dir, "%s/%s", base, best) < sizeof component_dir;
}

// --- Lecture minimale de la réponse (protobuf VisualAnnotation : lignes, champ 2) ---
typedef struct {
  char *text;
  int x, y, width, height;
} Fragment;

static int read_varint(const uint8_t **cursor, const uint8_t *end, uint64_t *value) {
  uint64_t result = 0;
  for (int shift = 0; *cursor < end && shift < 64; shift += 7) {
    uint8_t byte = *(*cursor)++;
    result |= (uint64_t)(byte & 0x7f) << shift;
    if (!(byte & 0x80)) {
      *value = result;
      return 0;
    }
  }
  return -1;
}

// Lit un champ et avance. Type 0 : *value ; type 2 : *sub et *sub_length. Rend -1 si la réponse est abîmée.
static int read_field(const uint8_t **cursor, const uint8_t *end, uint32_t *number, int *type,
                      uint64_t *value, const uint8_t **sub, size_t *sub_length) {
  uint64_t key;
  if (read_varint(cursor, end, &key)) return -1;
  *number = (uint32_t)(key >> 3);
  *type = (int)(key & 7);
  switch (*type) {
    case 0:
      return read_varint(cursor, end, value);
    case 1:
      if (end - *cursor < 8) return -1;
      *cursor += 8;
      return 0;
    case 5:
      if (end - *cursor < 4) return -1;
      *cursor += 4;
      return 0;
    case 2: {
      uint64_t length;
      if (read_varint(cursor, end, &length) || length > (uint64_t)(end - *cursor)) return -1;
      *sub = *cursor;
      *sub_length = (size_t)length;
      *cursor += length;
      return 0;
    }
    default:
      return -1;
  }
}

static void read_box(const uint8_t *cursor, size_t length, Fragment *fragment) {
  const uint8_t *end = cursor + length, *sub;
  size_t sub_length;
  uint32_t number;
  int type;
  uint64_t value = 0;
  while (cursor < end && !read_field(&cursor, end, &number, &type, &value, &sub, &sub_length)) {
    if (type != 0) continue;
    if (number == 1) fragment->x = (int32_t)value;
    else if (number == 2) fragment->y = (int32_t)value;
    else if (number == 3) fragment->width = (int32_t)value;
    else if (number == 4) fragment->height = (int32_t)value;
  }
}

static int read_fragment(const uint8_t *cursor, size_t length, Fragment *fragment) {
  const uint8_t *end = cursor + length, *sub = NULL;
  size_t sub_length = 0;
  uint32_t number;
  int type;
  uint64_t value = 0;
  memset(fragment, 0, sizeof *fragment);
  while (cursor < end) {
    if (read_field(&cursor, end, &number, &type, &value, &sub, &sub_length)) return -1;
    if (number == 2 && type == 2) read_box(sub, sub_length, fragment);
    else if (number == 3 && type == 2) {
      free(fragment->text);
      fragment->text = malloc(sub_length + 1);
      if (!fragment->text) return -1;
      memcpy(fragment->text, sub, sub_length);
      fragment->text[sub_length] = '\0';
    }
  }
  if (!fragment->text) fragment->text = strdup("");
  return fragment->text ? 0 : -1;
}

// Deux fragments sont sur la même ligne du document quand leurs milieux sont proches en hauteur.
static bool same_line(const Fragment *a, const Fragment *b) {
  int tolerance = (a->height < b->height ? a->height : b->height) / 2;
  return abs((a->y + a->height / 2) - (b->y + b->height / 2)) <= tolerance;
}

static int by_position(const void *left, const void *right) {
  const Fragment *a = left, *b = right;
  if (!same_line(a, b)) return a->y + a->height / 2 < b->y + b->height / 2 ? -1 : 1;
  return (a->x > b->x) - (a->x < b->x);
}

int main(int argc, char **argv) {
  bool light = false, raw = false;
  for (int index = 1; index < argc; index++) {
    if (!strcmp(argv[index], "--light")) light = true;
    else if (!strcmp(argv[index], "--raw")) raw = true;
    else fail(EXIT_USAGE, "usage : screen-ai-ocr [--light] [--raw] < image");
  }

  // 1. Image sur l'entrée standard.
  CFMutableDataRef input = CFDataCreateMutable(NULL, 0);
  uint8_t chunk[65536];
  ssize_t count;
  while ((count = read(STDIN_FILENO, chunk, sizeof chunk)) > 0) {
    if ((size_t)CFDataGetLength(input) + (size_t)count > MAX_INPUT_BYTES) fail(EXIT_FAILED, "image trop grosse");
    CFDataAppendBytes(input, chunk, count);
  }
  if (CFDataGetLength(input) == 0) fail(EXIT_FAILED, "aucune image sur l'entrée standard");
  CGImageSourceRef source = CGImageSourceCreateWithData(input, NULL);
  CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, NULL) : NULL;
  if (!image) fail(EXIT_FAILED, "image illisible");
  size_t full_width = CGImageGetWidth(image), full_height = CGImageGetHeight(image);
  // Vérifié avant tout décodage : CGImageSource ne lit ici que l'en-tête.
  if (full_width == 0 || full_height == 0 || full_width > MAX_PIXELS || full_height > MAX_PIXELS / full_width) fail(EXIT_FAILED, "image trop grande (plus de 100 millions de pixels)");

  // 2. Bibliothèque, chargée depuis le dossier où Chrome l'a téléchargée.
  if (!find_component()) {
    fail(EXIT_NO_COMPONENT, "composant Screen AI introuvable (dans Chrome : chrome://components, « Screen AI », « Rechercher des mises à jour » ; ou une copie locale : npm run screen-ai:copy ; ou VISION_SCREEN_AI_DIR)");
  }
  char library[PATH_MAX];
  if ((size_t)snprintf(library, sizeof library, "%s/" LIBRARY, component_dir) >= sizeof library) fail(EXIT_NO_COMPONENT, "chemin du composant trop long");
  void *handle = dlopen(library, RTLD_NOW | RTLD_LOCAL);
  if (!handle) {
    fprintf(stderr, NAME " : bibliothèque Screen AI inutilisable : %s\n", dlerror());
    return EXIT_FAILED;
  }
#define SYMBOL(type, name)                                                                  \
  type name = (type)dlsym(handle, #name);                                                   \
  if (!name) fail(EXIT_FAILED, "bibliothèque Screen AI incompatible (fonction absente : " #name ")");
  SYMBOL(SetFileContentFunctionsFn, SetFileContentFunctions)
  SYMBOL(InitOCRFn, InitOCRUsingCallback)
  SYMBOL(SetOCRLightModeFn, SetOCRLightMode)
  SYMBOL(GetMaxImageDimensionFn, GetMaxImageDimension)
  SYMBOL(PerformOCRFn, PerformOCR)
  SYMBOL(FreeCharArrayFn, FreeLibraryAllocatedCharArray)

  // La bibliothèque écrit son journal sur la sortie d'erreur : elle est détournée le temps des appels,
  // pour que seuls les messages de ce programme y paraissent.
  fflush(stderr);
  int saved_stderr = dup(STDERR_FILENO);
  int silence = open("/dev/null", O_WRONLY);
  if (saved_stderr >= 0 && silence >= 0) dup2(silence, STDERR_FILENO);
  if (silence >= 0) close(silence);
#define RESTORE_STDERR()                    \
  do {                                      \
    if (saved_stderr >= 0) {                \
      fflush(stderr);                       \
      dup2(saved_stderr, STDERR_FILENO);    \
      close(saved_stderr);                  \
      saved_stderr = -1;                    \
    }                                       \
  } while (0)

  SetFileContentFunctions(file_size, file_content);
  if (light) SetOCRLightMode(true);
  if (!InitOCRUsingCallback()) {
    RESTORE_STDERR();
    fail(EXIT_FAILED, "la bibliothèque Screen AI n'a pas pu charger ses modèles");
  }

  // 3. Pixels BGRA sur fond blanc. Au-delà de sa dimension maximale, la bibliothèque réduirait
  // elle-même l'image : la réduction est faite ici, avec une interpolation de qualité.
  uint32_t max_dimension = GetMaxImageDimension();
  double scale = 1.0;
  size_t longest = full_width > full_height ? full_width : full_height;
  if (max_dimension && longest > max_dimension) scale = (double)max_dimension / (double)longest;
  size_t width = (size_t)((double)full_width * scale + 0.5), height = (size_t)((double)full_height * scale + 0.5);
  if (width < 1) width = 1;
  if (height < 1) height = 1;
  size_t row_bytes = width * 4;
  uint8_t *pixels = calloc(height, row_bytes);
  CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef context = pixels
    ? CGBitmapContextCreate(pixels, width, height, 8, row_bytes, colors, kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little)
    : NULL;
  if (!context) {
    RESTORE_STDERR();
    fail(EXIT_FAILED, "mémoire insuffisante pour l'image");
  }
  CGContextSetRGBFillColor(context, 1, 1, 1, 1);
  CGContextFillRect(context, CGRectMake(0, 0, width, height));
  CGContextSetInterpolationQuality(context, kCGInterpolationHigh);
  CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
  CGContextRelease(context);

  static void *functions[16];
  for (int index = 0; index < 16; index++) functions[index] = (void *)no_op;
  PixelRef pixel_ref;
  memset(&pixel_ref, 0, sizeof pixel_ref);
  pixel_ref.functions = functions;
  pixel_ref.references = 1;
  pixel_ref.width = (int32_t)width;
  pixel_ref.height = (int32_t)height;
  pixel_ref.pixels = pixels;
  pixel_ref.rowBytes = row_bytes;
  Bitmap bitmap;
  memset(&bitmap, 0, sizeof bitmap);
  bitmap.pixelRef = &pixel_ref;
  bitmap.pixmap.pixels = pixels;
  bitmap.pixmap.rowBytes = row_bytes;
  bitmap.pixmap.info.colorType = 6;
  bitmap.pixmap.info.alphaType = 2;
  bitmap.pixmap.info.width = (int32_t)width;
  bitmap.pixmap.info.height = (int32_t)height;

  // 4. Reconnaissance.
  uint32_t length = 0;
  char *answer = PerformOCR(&bitmap, &length);
  RESTORE_STDERR();
  if (!answer) fail(EXIT_FAILED, "la bibliothèque Screen AI n'a rien rendu");

  // 5. Fragments de texte et leurs boîtes.
  const uint8_t *cursor = (const uint8_t *)answer, *end = cursor + length, *sub = NULL;
  size_t sub_length = 0, total = 0, capacity = 64;
  uint32_t number;
  int type;
  uint64_t value = 0;
  Fragment *fragments = malloc(capacity * sizeof *fragments);
  if (!fragments) fail(EXIT_FAILED, "mémoire insuffisante");
  while (cursor < end) {
    if (read_field(&cursor, end, &number, &type, &value, &sub, &sub_length)) fail(EXIT_FAILED, "réponse de la bibliothèque illisible");
    if (number != 2 || type != 2) continue;
    if (total == MAX_FRAGMENTS) fail(EXIT_FAILED, "réponse de la bibliothèque trop longue");
    if (total == capacity) {
      capacity *= 2;
      fragments = realloc(fragments, capacity * sizeof *fragments);
      if (!fragments) fail(EXIT_FAILED, "mémoire insuffisante");
    }
    if (read_fragment(sub, sub_length, &fragments[total])) fail(EXIT_FAILED, "réponse de la bibliothèque illisible");
    total++;
  }
  FreeLibraryAllocatedCharArray(answer);

  // La bibliothèque rend des fragments (un libellé et sa valeur peuvent être séparés), par blocs.
  // Les lignes du document sont recomposées : de haut en bas, et de gauche à droite sur une même ligne.
  if (!raw) qsort(fragments, total, sizeof *fragments, by_position);
  for (size_t index = 0; index < total; index++) {
    if (index > 0) fputc(!raw && same_line(&fragments[index - 1], &fragments[index]) ? ' ' : '\n', stdout);
    fputs(fragments[index].text, stdout);
  }
  if (total) fputc('\n', stdout);
  fflush(stdout);
  // Sortie directe, sans décharger la bibliothèque : ses fils d'exécution internes sont encore actifs.
  _exit(0);
}
