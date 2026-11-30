// LD_PRELOAD: fail chosen syscalls on files whose path contains IOFAULT_MATCH, while the file IOFAULT_ARM exists.
// The ARM file's content is "<op> <errno> <skip>": op = write|sync|read|trunc, errno number, calls to let pass first.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/syscall.h>
static __thread int busy; static int seen; static char last[128];
static int hit(int fd, const char *op) {
  const char *arm = getenv("IOFAULT_ARM"); if (!arm || busy) return 0;
  busy = 1; int e = 0; char b[128] = {0};
  int f = syscall(SYS_openat, AT_FDCWD, arm, O_RDONLY, 0);
  if (f >= 0) {
    ssize_t n = syscall(SYS_read, f, b, 127); syscall(SYS_close, f);
    char what[16], suffix[32] = ""; int err = 0, skip = 0;
    if (n > 0 && sscanf(b, "%15s %d %d %31s", what, &err, &skip, suffix) >= 3 && !strcmp(what, op)) {
      if (strcmp(last, b)) { strcpy(last, b); seen = 0; }
      char l[64], p[512]; snprintf(l, 64, "/proc/self/fd/%d", fd);
      ssize_t k = readlink(l, p, 511); if (k > 0) { p[k] = 0;
        const char *m = getenv("IOFAULT_MATCH"); size_t sl = strlen(suffix);
        int endok = !sl || (k >= (ssize_t)sl && !strcmp(p + k - sl, suffix));
        if (m && strstr(p, m) && endok && seen++ >= skip) e = err; } } }
  busy = 0; return e;
}
#define FAIL(op) do { int e = hit(fd, op); if (e) { errno = e; return -1; } } while (0)
#define NEXT(n) ((__typeof__(&n))dlsym(RTLD_NEXT, #n))
ssize_t pwrite64(int fd, const void *b, size_t n, off64_t o) { FAIL("write"); return syscall(SYS_pwrite64, fd, b, n, o); }
ssize_t pwrite(int fd, const void *b, size_t n, off_t o) { FAIL("write"); return syscall(SYS_pwrite64, fd, b, n, o); }
ssize_t pread64(int fd, void *b, size_t n, off64_t o) { FAIL("read"); return syscall(SYS_pread64, fd, b, n, o); }
ssize_t pread(int fd, void *b, size_t n, off_t o) { FAIL("read"); return syscall(SYS_pread64, fd, b, n, o); }
int fsync(int fd) { FAIL("sync"); return syscall(SYS_fsync, fd); }
int fdatasync(int fd) { FAIL("sync"); return syscall(SYS_fdatasync, fd); }
int ftruncate64(int fd, off64_t n) { FAIL("trunc"); return syscall(SYS_ftruncate, fd, n); }
int ftruncate(int fd, off_t n) { FAIL("trunc"); return syscall(SYS_ftruncate, fd, n); }
