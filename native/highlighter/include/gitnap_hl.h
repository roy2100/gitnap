#ifndef GITNAP_HL_H
#define GITNAP_HL_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    uint32_t start;
    uint32_t len;
    uint8_t  cls;
} GitNapSpan;

typedef struct {
    GitNapSpan* ptr;
    size_t      len;
    size_t      cap;
} GitNapSpanBuf;

int gitnap_hl_supports(const char* path_ptr, size_t path_len);

GitNapSpanBuf gitnap_hl_highlight(
    const char* path_ptr,
    size_t      path_len,
    const char* src_ptr,
    size_t      src_len,
    size_t      max_spans
);

void gitnap_hl_free(GitNapSpanBuf buf);

#ifdef __cplusplus
}
#endif

#endif
