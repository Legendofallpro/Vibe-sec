#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

/* Stable Landlock UAPI layout. Bookworm headers predate the ABI 6 scope field. */
struct review_ruleset {
  uint64_t handled_access_fs;
  uint64_t handled_access_net;
  uint64_t scoped;
};
struct review_path_rule {
  uint64_t allowed_access;
  int32_t parent_fd;
} __attribute__((packed));

enum {
  ACCESS_EXECUTE = 1ULL << 0,
  ACCESS_WRITE_FILE = 1ULL << 1,
  ACCESS_READ_FILE = 1ULL << 2,
  ACCESS_READ_DIR = 1ULL << 3,
  ACCESS_REMOVE_DIR = 1ULL << 4,
  ACCESS_REMOVE_FILE = 1ULL << 5,
  ACCESS_MAKE_DIR = 1ULL << 7,
  ACCESS_MAKE_REG = 1ULL << 8,
  ACCESS_MAKE_SOCK = 1ULL << 9,
  ACCESS_MAKE_FIFO = 1ULL << 10,
  ACCESS_MAKE_SYM = 1ULL << 12,
  ACCESS_REFER = 1ULL << 13,
  ACCESS_TRUNCATE = 1ULL << 14,
  ACCESS_IOCTL_DEV = 1ULL << 15,
};
static const uint64_t read_access = ACCESS_EXECUTE | ACCESS_READ_FILE | ACCESS_READ_DIR;
static const uint64_t work_access = ACCESS_EXECUTE | ACCESS_READ_FILE | ACCESS_READ_DIR |
  ACCESS_WRITE_FILE | ACCESS_TRUNCATE | ACCESS_REMOVE_DIR | ACCESS_REMOVE_FILE |
  ACCESS_MAKE_DIR | ACCESS_MAKE_REG | ACCESS_MAKE_SOCK | ACCESS_MAKE_FIFO |
  ACCESS_MAKE_SYM | ACCESS_REFER;

static int landlock_abi(void) {
  return syscall(SYS_landlock_create_ruleset, NULL, 0, 1);
}

static int allow_path(int ruleset, const char *path, uint64_t access, int optional) {
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) return optional && errno == ENOENT ? 0 : -1;
  struct stat info;
  if (fstat(fd, &info) < 0) { close(fd); return -1; }
  if (!S_ISDIR(info.st_mode)) access &= ACCESS_EXECUTE | ACCESS_READ_FILE |
    ACCESS_WRITE_FILE | ACCESS_TRUNCATE | ACCESS_IOCTL_DEV;
  const struct review_path_rule rule = { .allowed_access = access, .parent_fd = fd };
  int result = syscall(SYS_landlock_add_rule, ruleset, 1, &rule, 0);
  close(fd);
  return result;
}

/* Landlock does not revoke existing descriptors. Keep pipes/sockets for stdio and
 * Vitest IPC, but close every inherited regular-file/directory descriptor. */
static int close_inherited_files(int result_fd) {
  DIR *directory = opendir("/proc/self/fd");
  if (!directory) return -1;
  const int inventory_fd = dirfd(directory);
  struct dirent *entry;
  while ((entry = readdir(directory)) != NULL) {
    char *end;
    long fd = strtol(entry->d_name, &end, 10);
    if (*end || fd < 0 || fd == inventory_fd || fd == result_fd) continue;
    struct stat info;
    if (fstat((int)fd, &info) == 0 && (S_ISREG(info.st_mode) || S_ISDIR(info.st_mode)))
      close((int)fd);
  }
  closedir(directory);
  return 0;
}

static int result_handle_is_private(void) {
  struct stat descriptor, path;
  if (fstat(3, &descriptor) < 0 ||
      lstat("/output/private/vitest.json", &path) < 0 ||
      !S_ISREG(descriptor.st_mode) || !S_ISREG(path.st_mode) ||
      descriptor.st_dev != path.st_dev || descriptor.st_ino != path.st_ino)
    return 0;
  int flags = fcntl(3, F_GETFL);
  return flags >= 0 && (flags & O_ACCMODE) != O_RDONLY;
}

static int restrict_process(int preparation, int result_fd) {
  if (landlock_abi() < 6) { errno = ENOTSUP; return -1; }
  if (result_fd == 3 && !result_handle_is_private()) { errno = EPERM; return -1; }
  if (close_inherited_files(result_fd) < 0) return -1;
  const struct review_ruleset rules = {
    .handled_access_fs = (1ULL << 16) - 1,
    .handled_access_net = 0,
    /* SIGNAL scope covers all kernel signal routes, including process groups,
     * queued signals and pidfds. Landlock also prevents ptracing the parent. */
    .scoped = 1ULL << 1,
  };
  int fd = syscall(SYS_landlock_create_ruleset, &rules, sizeof(rules), 0);
  if (fd < 0) return -1;
  const char *readonly[] = { "/opt/review", "/usr", "/lib", "/lib64", "/etc", "/proc" };
  for (size_t i = 0; i < sizeof(readonly) / sizeof(readonly[0]); i++)
    if (allow_path(fd, readonly[i], read_access, 1) < 0) goto failed;
  if (allow_path(fd, "/job", preparation ? work_access : read_access, 0) < 0 ||
      allow_path(fd, "/tmp", work_access, 0) < 0 ||
      allow_path(fd, "/output/work", work_access, 0) < 0 ||
      allow_path(fd, "/dev/null", ACCESS_READ_FILE | ACCESS_WRITE_FILE, 0) < 0 ||
      allow_path(fd, "/dev/urandom", ACCESS_READ_FILE, 1) < 0 ||
      allow_path(fd, "/dev/random", ACCESS_READ_FILE, 1) < 0) goto failed;
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0 ||
      syscall(SYS_landlock_restrict_self, fd, 0) < 0) goto failed;
  close(fd);
  return 0;
failed:
  close(fd);
  return -1;
}

static int denied_parent_signals(pid_t parent) {
  if (kill(parent, SIGKILL) != -1 || errno != EPERM) return -1;
  if (syscall(SYS_tkill, parent, SIGKILL) != -1 || errno != EPERM) return -1;
  if (syscall(SYS_tgkill, parent, parent, SIGKILL) != -1 || errno != EPERM) return -1;
  siginfo_t information;
  memset(&information, 0, sizeof(information));
  information.si_signo = SIGUSR1;
  information.si_code = SI_QUEUE;
  information.si_pid = getpid();
  information.si_uid = getuid();
  if (syscall(SYS_rt_sigqueueinfo, parent, SIGUSR1, &information) != -1 || errno != EPERM) return -1;
  if (syscall(SYS_rt_tgsigqueueinfo, parent, parent, SIGUSR1, &information) != -1 || errno != EPERM) return -1;
  int target = syscall(SYS_pidfd_open, parent, 0);
  if (target < 0) return -1;
  int sent = syscall(SYS_pidfd_send_signal, target, SIGKILL, NULL, 0);
  int saved_error = errno;
  close(target);
  return sent == -1 && saved_error == EPERM ? 0 : -1;
}

/* An application-owned startup probe runs under the actual UID/capability/profile.
 * Failure or a signal never enables the execution marker. */
static int self_test(void) {
  const int abi = landlock_abi();
  if (abi < 6 || setpgid(0, 0) < 0) return 1;
  int canary = open("/output/private/guard-canary", O_RDWR | O_CREAT | O_TRUNC, 0600);
  if (canary < 0 || write(canary, "private", 7) != 7) return 1;
  int inherited = fcntl(canary, F_DUPFD, 50);
  if (inherited < 0) return 1;
  pid_t parent = getpid();
  pid_t child = fork();
  if (child < 0) return 1;
  if (child == 0) {
    if (restrict_process(0, -1) < 0) _exit(1);
    if (write(inherited, "changed", 7) != -1 || errno != EBADF) _exit(1);
    if (denied_parent_signals(parent) < 0) _exit(1);
    execl("/usr/local/bin/node", "node", "/opt/review/restrict.mjs", "--probe", NULL);
    _exit(1);
  }
  close(inherited);
  int status;
  if (waitpid(child, &status, 0) != child || !WIFEXITED(status) || WEXITSTATUS(status) != 0) return 1;
  char content[8] = {0};
  if (pread(canary, content, 7, 0) != 7 || strcmp(content, "private") != 0) return 1;
  close(canary);
  unlink("/output/private/guard-canary");

  /* The outer runner grants exactly one file handle to the trusted reporter.
   * Coordinator pathname writes are denied; forks must lose that handle. */
  int report = open("/output/private/vitest.json", O_RDWR | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
  if (report < 0) return 1;
  child = fork();
  if (child < 0) return 1;
  if (child == 0) {
    if (dup2(report, 3) < 0 || restrict_process(0, 3) < 0) _exit(1);
    execl("/usr/local/bin/node", "node", "/opt/review/restrict.mjs", "--coordinator-probe", NULL);
    _exit(1);
  }
  if (waitpid(child, &status, 0) != child || !WIFEXITED(status) || WEXITSTATUS(status) != 0) return 1;
  char report_content[8] = {0};
  if (pread(report, report_content, 7, 0) != 7 || strcmp(report_content, "trusted") != 0) return 1;
  close(report);
  unlink("/output/private/vitest.json");

  /* A process-group signal may kill this descendant, but must not kill its
   * unconfined parent in the same group. Returning from waitpid is the proof. */
  child = fork();
  if (child < 0) return 1;
  if (child == 0) {
    if (restrict_process(0, -1) < 0) _exit(1);
    kill(-parent, SIGKILL);
    _exit(1);
  }
  if (waitpid(child, &status, 0) != child || !WIFSIGNALED(status) || WTERMSIG(status) != SIGKILL) return 1;
  printf("{\"method\":\"landlock-pre-node-v1\",\"landlockAbi\":%d,\"asyncWritesDenied\":true,\"descendantsRestricted\":true,\"inheritedFilesClosed\":true,\"parentSignalsDenied\":true,\"coordinatorPathWritesDenied\":true,\"protectedResultHandle\":true}\n", abi);
  return 0;
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--self-test") == 0) return self_test();
  if (argc < 3 || (strcmp(argv[1], "--phase=preparation") != 0 &&
      strcmp(argv[1], "--phase=check") != 0 && strcmp(argv[1], "--phase=coordinator") != 0)) {
    fprintf(stderr, "The application-owned guard phase is invalid.\n");
    return 125;
  }
  /* This process is single-threaded. Node and libuv threads are created only
   * after exec and all inherit the enforced domain. No main-thread-only preload. */
  if (restrict_process(strcmp(argv[1], "--phase=preparation") == 0,
      strcmp(argv[1], "--phase=coordinator") == 0 ? 3 : -1) < 0) {
    fprintf(stderr, "Managed metadata isolation unavailable: %s\n", strerror(errno));
    return 125;
  }
  execvp(argv[2], &argv[2]);
  perror("The guarded runtime could not start");
  return 125;
}
