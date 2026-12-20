// Filesystem boundary of a short-lived offline reader on Linux 6.7+.
// No home directory, user configuration, credentials or other tenants' files.
#define _GNU_SOURCE
#include <linux/landlock.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <errno.h>
static void check(int ok) { if (!ok) { perror("reader sandbox"); exit(125); } }
static void allow(int fd,const char *path,uint64_t access,int optional) {
    int p=open(path,O_PATH|O_CLOEXEC);
    if(p<0 && optional && errno==ENOENT) return;
    check(p>=0);
    struct stat s;
    check(fstat(p,&s)==0);
    if(!S_ISDIR(s.st_mode)) access&=LANDLOCK_ACCESS_FS_READ_FILE|LANDLOCK_ACCESS_FS_EXECUTE|LANDLOCK_ACCESS_FS_WRITE_FILE;
    struct landlock_path_beneath_attr rule={.allowed_access=access,.parent_fd=p};
    check(syscall(SYS_landlock_add_rule,fd,LANDLOCK_RULE_PATH_BENEATH,&rule,0)==0);
    close(p);
}
int main(int argc,char **argv) {
    // guard scratch node reader modules chrome-runtime
    check(argc==6);
    check(socket(AF_INET,SOCK_STREAM,0)==-1 && errno==EAFNOSUPPORT);
    check(socket(AF_INET6,SOCK_STREAM,0)==-1 && errno==EAFNOSUPPORT);
    check(syscall(SYS_landlock_create_ruleset,NULL,0,LANDLOCK_CREATE_RULESET_VERSION)>=4);
    const uint64_t read=LANDLOCK_ACCESS_FS_READ_FILE|LANDLOCK_ACCESS_FS_READ_DIR;
    const uint64_t run=read|LANDLOCK_ACCESS_FS_EXECUTE;
    const uint64_t all=(LANDLOCK_ACCESS_FS_TRUNCATE<<1)-1;
    struct landlock_ruleset_attr rules={.handled_access_fs=all,
      .handled_access_net=LANDLOCK_ACCESS_NET_CONNECT_TCP|LANDLOCK_ACCESS_NET_BIND_TCP};
    int fd=syscall(SYS_landlock_create_ruleset,&rules,sizeof(rules),0);
    check(fd>=0);
    const char *files[]={"/etc/ssl/openssl.cnf","/etc/ld.so.cache","/etc/fonts","/etc/localtime","/etc/os-release",
      "/proc/self","/proc/cpuinfo","/proc/meminfo","/proc/stat","/proc/uptime","/proc/sys/kernel/random",
      "/sys/bus/pci","/sys/devices","/sys/fs/cgroup","/dev/random","/dev/urandom","/dev/zero","/var/cache/fontconfig",NULL};
    for(int i=0;files[i];i++) allow(fd,files[i],read,1);
    allow(fd,"/usr",run,0);
    allow(fd,"/dev/null",read|LANDLOCK_ACCESS_FS_WRITE_FILE,0);
    allow(fd,argv[1],all&~LANDLOCK_ACCESS_FS_EXECUTE,0);
    allow(fd,argv[2],run,0);
    allow(fd,argv[3],read,0);
    allow(fd,argv[4],run,0);
    allow(fd,argv[5],run,0);
    check(chdir(argv[1])==0);
    check(prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)==0);
    check(syscall(SYS_landlock_restrict_self,fd,0)==0);
    close(fd);
    char *file;
    check(asprintf(&file,"%s/worker.mjs",argv[3])>0);
    execl(argv[2],argv[2],"--max-old-space-size=440",file,NULL);
    return 125;
}
