#define _GNU_SOURCE
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <systemd/sd-bus.h>
#include <time.h>

typedef struct {
    uint32_t target_id;
    int got_event;        /* 0=none, 1=ActionInvoked, 2=NotificationClosed */
    uint32_t close_reason;
    char action_key[128];
} NotifyWaitState;

static int on_action_invoked(sd_bus_message *m, void *userdata, sd_bus_error *ret_error) {
    (void)ret_error;
    NotifyWaitState *st = (NotifyWaitState *)userdata;
    uint32_t id = 0;
    const char *key = NULL;
    int r = sd_bus_message_read(m, "us", &id, &key);
    if (r < 0) return 0;
    if (id == st->target_id) {
        st->got_event = 1;
        if (key) {
            snprintf(st->action_key, sizeof(st->action_key), "%s", key);
        } else {
            st->action_key[0] = '\0';
        }
    }
    return 0;
}

static int on_notification_closed(sd_bus_message *m, void *userdata, sd_bus_error *ret_error) {
    (void)ret_error;
    NotifyWaitState *st = (NotifyWaitState *)userdata;
    uint32_t id = 0;
    uint32_t reason = 0;
    int r = sd_bus_message_read(m, "uu", &id, &reason);
    if (r < 0) return 0;
    if (id == st->target_id && st->got_event == 0) {
        st->got_event = 2;
        st->close_reason = reason;
    }
    return 0;
}

static uint64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)ts.tv_nsec / 1000000ULL;
}

/*
 * Sends one org.freedesktop.Notifications.Notify call with actions:
 *   ["default", "Open", action_key, action_label]
 * Subscribes to ActionInvoked and NotificationClosed on the SAME connection
 * before calling Notify so no fast click is missed.
 * Waits up to wait_ms for an event. If no event arrives and auto_close != 0,
 * calls CloseNotification(id) and pumps briefly for NotificationClosed.
 *
 * Returns:
 *   >= 0: event kind (1=ActionInvoked, 2=NotificationClosed, 3=Timeout)
 *   <  0: negative errno on D-Bus failure
 */
int32_t cohors_notify_send_and_wait(
    const char *app_name,
    const char *summary,
    const char *body,
    const char *action_key,
    const char *action_label,
    int32_t expire_ms,
    int32_t wait_ms,
    int32_t auto_close,
    uint32_t *out_id,
    uint32_t *out_close_reason,
    uint8_t *out_action_buf,
    size_t out_action_cap,
    size_t *out_action_len
) {
    sd_bus *bus = NULL;
    sd_bus_slot *slot_action = NULL;
    sd_bus_slot *slot_closed = NULL;
    sd_bus_message *call = NULL;
    sd_bus_message *reply = NULL;
    sd_bus_error err = SD_BUS_ERROR_NULL;
    NotifyWaitState st;
    memset(&st, 0, sizeof(st));

    if (out_id) *out_id = 0;
    if (out_close_reason) *out_close_reason = 0;
    if (out_action_len) *out_action_len = 0;

    int r = sd_bus_open_user(&bus);
    if (r < 0) goto finish;

    r = sd_bus_match_signal(
        bus,
        &slot_action,
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
        "ActionInvoked",
        on_action_invoked,
        &st
    );
    if (r < 0) goto finish;

    r = sd_bus_match_signal(
        bus,
        &slot_closed,
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
        "NotificationClosed",
        on_notification_closed,
        &st
    );
    if (r < 0) goto finish;

    r = sd_bus_message_new_method_call(
        bus,
        &call,
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
        "Notify"
    );
    if (r < 0) goto finish;

    r = sd_bus_message_append(
        call,
        "susss",
        app_name ? app_name : "Cohors",
        (uint32_t)0,
        "",
        summary ? summary : "",
        body ? body : ""
    );
    if (r < 0) goto finish;

    /* actions: as */
    r = sd_bus_message_open_container(call, 'a', "s");
    if (r < 0) goto finish;
    r = sd_bus_message_append(call, "ss", "default", "Open");
    if (r < 0) goto finish;
    if (action_key && action_key[0] != '\0' && action_label && action_label[0] != '\0') {
        r = sd_bus_message_append(call, "ss", action_key, action_label);
        if (r < 0) goto finish;
    }
    r = sd_bus_message_close_container(call);
    if (r < 0) goto finish;

    /* hints: a{sv} (urgency = normal (1)) */
    r = sd_bus_message_open_container(call, 'a', "{sv}");
    if (r < 0) goto finish;
    r = sd_bus_message_open_container(call, 'e', "sv");
    if (r < 0) goto finish;
    r = sd_bus_message_append(call, "s", "urgency");
    if (r < 0) goto finish;
    r = sd_bus_message_open_container(call, 'v', "y");
    if (r < 0) goto finish;
    r = sd_bus_message_append(call, "y", (uint8_t)1);
    if (r < 0) goto finish;
    r = sd_bus_message_close_container(call);
    if (r < 0) goto finish;
    r = sd_bus_message_close_container(call);
    if (r < 0) goto finish;
    r = sd_bus_message_close_container(call);
    if (r < 0) goto finish;

    r = sd_bus_message_append(call, "i", expire_ms);
    if (r < 0) goto finish;

    r = sd_bus_call(bus, call, 5000000ULL, &err, &reply);
    if (r < 0) goto finish;

    uint32_t id = 0;
    r = sd_bus_message_read(reply, "u", &id);
    if (r < 0) goto finish;
    st.target_id = id;
    if (out_id) *out_id = id;

    uint64_t deadline = now_ms() + (uint64_t)(wait_ms > 0 ? wait_ms : 0);
    while (st.got_event == 0) {
        r = sd_bus_process(bus, NULL);
        if (r < 0) goto finish;
        if (r > 0) continue;
        uint64_t cur = now_ms();
        if (cur >= deadline) break;
        uint64_t rem_us = (deadline - cur) * 1000ULL;
        if (rem_us > 100000ULL) rem_us = 100000ULL;
        r = sd_bus_wait(bus, rem_us);
        if (r < 0 && r != -EINTR) goto finish;
    }

    if (st.got_event == 0 && auto_close != 0 && id > 0) {
        sd_bus_error close_err = SD_BUS_ERROR_NULL;
        (void)sd_bus_call_method(
            bus,
            "org.freedesktop.Notifications",
            "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications",
            "CloseNotification",
            &close_err,
            NULL,
            "u",
            id
        );
        sd_bus_error_free(&close_err);
        uint64_t close_deadline = now_ms() + 1000ULL;
        while (st.got_event == 0) {
            r = sd_bus_process(bus, NULL);
            if (r < 0) break;
            if (r > 0) continue;
            uint64_t cur = now_ms();
            if (cur >= close_deadline) break;
            (void)sd_bus_wait(bus, 50000ULL);
        }
    }

    if (st.got_event == 1) {
        size_t klen = strlen(st.action_key);
        if (out_action_buf && out_action_cap > 0) {
            size_t copy = klen < out_action_cap ? klen : out_action_cap;
            memcpy(out_action_buf, st.action_key, copy);
            if (out_action_len) *out_action_len = copy;
        }
        r = 1;
    } else if (st.got_event == 2) {
        if (out_close_reason) *out_close_reason = st.close_reason;
        r = 2;
    } else {
        r = 3;
    }

finish:
    sd_bus_error_free(&err);
    sd_bus_message_unref(reply);
    sd_bus_message_unref(call);
    sd_bus_slot_unref(slot_closed);
    sd_bus_slot_unref(slot_action);
    sd_bus_flush_close_unref(bus);
    return (int32_t)r;
}

/*
 * Proves the exact ActionInvoked(u, s) D-Bus signal callback path over the
 * live session D-Bus without waiting for a human click:
 * subscribes to org.cohors.SpikeNotify.ActionInvoked using the exact same
 * `on_action_invoked` callback, emits ActionInvoked(test_id, test_key) from a
 * second connection on the user session bus, and verifies receipt.
 *
 * Returns 1 if callback fired with matching id, 0 on timeout, <0 on errno.
 */
int32_t cohors_notify_prove_callback(
    uint32_t test_id,
    const char *test_key,
    uint8_t *out_action_buf,
    size_t out_action_cap,
    size_t *out_action_len
) {
    sd_bus *rx = NULL;
    sd_bus *tx = NULL;
    sd_bus_slot *slot = NULL;
    NotifyWaitState st;
    memset(&st, 0, sizeof(st));
    st.target_id = test_id;
    if (out_action_len) *out_action_len = 0;

    int r = sd_bus_open_user(&rx);
    if (r < 0) goto finish;
    r = sd_bus_open_user(&tx);
    if (r < 0) goto finish;

    r = sd_bus_match_signal(
        rx,
        &slot,
        NULL,
        "/org/cohors/SpikeNotify",
        "org.cohors.SpikeNotify",
        "ActionInvoked",
        on_action_invoked,
        &st
    );
    if (r < 0) goto finish;

    r = sd_bus_emit_signal(
        tx,
        "/org/cohors/SpikeNotify",
        "org.cohors.SpikeNotify",
        "ActionInvoked",
        "us",
        test_id,
        test_key ? test_key : "approve"
    );
    if (r < 0) goto finish;
    r = sd_bus_flush(tx);
    if (r < 0) goto finish;

    uint64_t deadline = now_ms() + 2000ULL;
    while (st.got_event == 0) {
        r = sd_bus_process(rx, NULL);
        if (r < 0) goto finish;
        if (r > 0) continue;
        uint64_t cur = now_ms();
        if (cur >= deadline) break;
        r = sd_bus_wait(rx, 50000ULL);
        if (r < 0 && r != -EINTR) goto finish;
    }

    if (st.got_event == 1) {
        size_t klen = strlen(st.action_key);
        if (out_action_buf && out_action_cap > 0) {
            size_t copy = klen < out_action_cap ? klen : out_action_cap;
            memcpy(out_action_buf, st.action_key, copy);
            if (out_action_len) *out_action_len = copy;
        }
        r = 1;
    } else {
        r = 0;
    }

finish:
    sd_bus_slot_unref(slot);
    sd_bus_flush_close_unref(tx);
    sd_bus_flush_close_unref(rx);
    return (int32_t)r;
}
