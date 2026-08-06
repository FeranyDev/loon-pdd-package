/*
 * 拼多多包裹 JSON 缓存插件 for Loon
 *
 * 工作方式：
 * 1. 拼多多 App 自己完成 Cookie、Token、anti-token、rctk-sign 等鉴权和动态签名。
 * 2. Loon 的 http-response 脚本只读取成功响应并保存 JSON。
 * 3. 访问 https://api.pinduoduo.com/loon/packages 时，由 http-request 脚本直接返回缓存。
 *
 * 不会主动重放包裹请求，也不会保存 Cookie、Token 或动态签名头。
 */

var SCRIPT_VERSION = "2.0.0";
var CACHE_KEY = "loon.pdd.package.cache.v2";
var ERROR_KEY = "loon.pdd.package.last_error.v2";
var PACKAGE_PATH = "/api/express_trackbox/station/package";
var TRIGGER_PATH = "/loon/packages";

main();

function main() {
  try {
    var requestUrl = $request && $request.url ? String($request.url) : "";
    var parsed = parseUrl(requestUrl);

    if (typeof $response !== "undefined" && $response) {
      if (parsed.path === PACKAGE_PATH) {
        return capturePackageResponse(parsed);
      }
      return $done({});
    }

    if (parsed.path === TRIGGER_PATH) {
      return serveCachedPackages(parsed);
    }

    return $done({});
  } catch (error) {
    console.log("[PDD Package] script error: " + errorMessage(error));

    if (typeof $response !== "undefined" && $response) {
      return $done({});
    }

    return finishJson(500, {
      success: false,
      error: "SCRIPT_ERROR",
      message: errorMessage(error),
      script_version: SCRIPT_VERSION
    });
  }
}

function capturePackageResponse(parsed) {
  var status = numberValue($response.status, 0);
  var bodyText = bodyToString($response.body);
  var payload = parseJsonSafely(bodyText);
  var capturedAt = new Date().toISOString();

  if (!payload) {
    writeLastError({
      captured_at: capturedAt,
      upstream_status: status,
      error: "INVALID_JSON",
      error_code: null,
      error_msg: "包裹接口响应不是有效 JSON"
    });
    console.log("[PDD Package] ignored non-JSON response, status=" + status);
    return $done({});
  }

  var successful = status >= 200 && status < 300 &&
    payload.success === true &&
    String(payload.error_code) === "0" &&
    payload.result && typeof payload.result === "object";

  if (!successful) {
    writeLastError({
      captured_at: capturedAt,
      upstream_status: status,
      error: "UPSTREAM_REJECTED",
      error_code: typeof payload.error_code === "undefined" ? null : payload.error_code,
      error_msg: typeof payload.error_msg === "undefined" ? "" : String(payload.error_msg)
    });
    console.log(
      "[PDD Package] upstream response not cached, status=" + status +
      ", error_code=" + String(payload.error_code)
    );
    return $done({});
  }

  var previous = readJson(CACHE_KEY) || {};
  var fingerprint = hashString(JSON.stringify(payload));
  var changed = previous.fingerprint !== fingerprint;
  var summary = summarizePayload(payload);
  var cache = {
    schema_version: 2,
    script_version: SCRIPT_VERSION,
    captured_at: capturedAt,
    captured_timestamp: Date.now(),
    source_url: stripSensitiveQuery(parsed),
    upstream_status: status,
    fingerprint: fingerprint,
    summary: summary,
    payload: payload
  };

  if (!writeJson(CACHE_KEY, cache)) {
    console.log("[PDD Package] failed to write package cache");
    return $done({});
  }

  // 成功缓存后清空上一条错误状态，但只影响本插件自己的 key。
  $persistentStore.write("", ERROR_KEY);

  console.log(
    "[PDD Package] cached response: stations=" + summary.station_count +
    ", waiting_packages=" + summary.waiting_package_count +
    ", out_packages=" + summary.out_package_count +
    ", changed=" + changed
  );

  if (booleanValue(argumentValue("notify", true), true) && (changed || !previous.captured_at)) {
    $notification.post(
      "拼多多包裹已更新",
      summary.waiting_package_count + " 个待取件包裹",
      summary.station_count + " 个驿站，" + summary.out_package_count + " 个已出库/历史包裹"
    );
  }

  // 响应脚本必须放行原始响应，不能使用 request 脚本的 response 包装格式。
  return $done({});
}

function serveCachedPackages(parsed) {
  var method = $request && $request.method ? String($request.method).toUpperCase() : "GET";

  if (method === "OPTIONS") {
    return $done({
      response: {
        status: 204,
        headers: corsHeaders("text/plain; charset=utf-8"),
        body: ""
      }
    });
  }

  if (getQueryParam(parsed.query, "clear") === "1") {
    $persistentStore.write("", CACHE_KEY);
    $persistentStore.write("", ERROR_KEY);
    return finishJson(200, {
      success: true,
      cleared: true,
      message: "包裹缓存已清除",
      script_version: SCRIPT_VERSION
    });
  }

  var cache = readJson(CACHE_KEY);
  var staleMinutes = nonNegativeNumber(argumentValue("stale_minutes", "60"), 60);

  if (getQueryParam(parsed.query, "status") === "1") {
    return finishJson(200, buildStatus(cache, staleMinutes));
  }

  if (!cache || !cache.payload) {
    return finishJson(404, {
      success: false,
      error: "CACHE_MISS",
      message: "还没有缓存包裹响应。请开启插件后，在拼多多 App 中打开一次包裹/多多驿站页面。",
      status_url: "https://api.pinduoduo.com/loon/packages?status=1",
      script_version: SCRIPT_VERSION
    });
  }

  var ageSeconds = cacheAgeSeconds(cache);
  var stale = isStale(ageSeconds, staleMinutes);
  var format = getQueryParam(parsed.query, "format");
  var rawRequested = getQueryParam(parsed.query, "raw") === "1" || format === "raw";
  var normalizedRequested = format === "normalized";
  var defaultOutput = stringValue(argumentValue("output", "normalized")).toLowerCase();
  var useRaw = rawRequested || (!normalizedRequested && defaultOutput === "raw");
  var extraHeaders = {
    "x-loon-pdd-cache": "hit",
    "x-loon-pdd-captured-at": cache.captured_at || "",
    "x-loon-pdd-cache-age": String(ageSeconds),
    "x-loon-pdd-cache-stale": stale ? "1" : "0"
  };

  if (useRaw) {
    return finishJson(200, cache.payload, extraHeaders);
  }

  return finishJson(200, normalizePackagePayload(cache.payload, cache, ageSeconds, stale), extraHeaders);
}

function normalizePackagePayload(payload, cache, ageSeconds, stale) {
  var result = payload && payload.result && typeof payload.result === "object"
    ? payload.result
    : {};
  var combineList = arrayValue(result.combine_list);
  var packageOutList = arrayValue(result.package_out_list);

  return {
    success: payload.success === true,
    error_code: payload.error_code,
    error_msg: payload.error_msg,
    cache: {
      source: "loon-response-cache",
      captured_at: cache.captured_at || null,
      age_seconds: ageSeconds,
      stale: stale,
      script_version: SCRIPT_VERSION
    },
    count: typeof result.count === "number" ? result.count : combineList.length,
    latest_operation_time: result.latest_operate_time || result.latest_operation_time || null,
    stations: combineList.map(function (station) {
      var tracks = arrayValue(station.combine_track_list);
      return {
        station_code: nullable(station.station_code),
        station_name: nullable(station.company_name),
        address: nullable(station.address),
        contact_phone: nullable(station.contact_phone),
        pickup_mode: nullable(station.pickup_mode),
        lighting_mode: nullable(station.lighting_mode),
        button_text: nullable(station.button_text),
        packages: tracks.map(function (track) {
          return {
            order_sn: nullable(track.order_sn),
            shipping_id: nullable(track.shipping_id),
            shipping_name: nullable(track.shipping_name),
            tracking_number: nullable(track.tracking_number),
            pickup_code: nullable(track.pick_code),
            operation_time: nullable(track.operation_time),
            image_url: nullable(track.pic_url),
            order_count: nullable(track.order_count),
            source_type: nullable(track.source_type),
            bind_light: nullable(track.bind_light_flag)
          };
        })
      };
    }),
    package_out_list: packageOutList.map(function (item) {
      return {
        address: nullable(item.address),
        operation_time: nullable(item.operate_time || item.operation_time),
        shipping_id: nullable(item.shipping_id),
        shipping_name: nullable(item.shipping_name),
        tracking_number: nullable(item.tracking_number),
        image_url: nullable(item.pic_url)
      };
    })
  };
}

function buildStatus(cache, staleMinutes) {
  var ageSeconds = cache ? cacheAgeSeconds(cache) : null;
  var lastError = readJson(ERROR_KEY);

  return {
    success: true,
    cache_available: !!(cache && cache.payload),
    captured_at: cache && cache.captured_at ? cache.captured_at : null,
    age_seconds: ageSeconds,
    stale_after_minutes: staleMinutes,
    stale: cache ? isStale(ageSeconds, staleMinutes) : null,
    summary: cache && cache.summary ? cache.summary : null,
    last_upstream_error: lastError || null,
    storage_policy: "仅保存包裹响应 JSON；不保存 Cookie、accesstoken、anti-token、rctk 或 rctk-sign",
    endpoints: {
      normalized: "https://api.pinduoduo.com/loon/packages?format=normalized",
      raw: "https://api.pinduoduo.com/loon/packages?format=raw",
      status: "https://api.pinduoduo.com/loon/packages?status=1",
      clear: "https://api.pinduoduo.com/loon/packages?clear=1"
    },
    loon_runtime: safeLoonRuntime(),
    script_version: SCRIPT_VERSION
  };
}

function summarizePayload(payload) {
  var result = payload && payload.result && typeof payload.result === "object"
    ? payload.result
    : {};
  var stations = arrayValue(result.combine_list);
  var waitingCount = 0;

  stations.forEach(function (station) {
    waitingCount += arrayValue(station.combine_track_list).length;
  });

  return {
    station_count: stations.length,
    waiting_package_count: waitingCount,
    out_package_count: arrayValue(result.package_out_list).length,
    result_count: typeof result.count === "number" ? result.count : stations.length
  };
}

function stripSensitiveQuery(parsed) {
  return parsed.scheme + "://" + parsed.host + parsed.path;
}

function cacheAgeSeconds(cache) {
  var timestamp = numberValue(cache && cache.captured_timestamp, 0);
  if (!timestamp && cache && cache.captured_at) {
    timestamp = Date.parse(cache.captured_at);
  }
  if (!timestamp || !isFinite(timestamp)) return 0;
  return Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
}

function isStale(ageSeconds, staleMinutes) {
  if (staleMinutes === 0) return false;
  return ageSeconds > staleMinutes * 60;
}

function writeLastError(value) {
  writeJson(ERROR_KEY, value);
}

function readJson(key) {
  var raw = $persistentStore.read(key);
  if (!raw) return null;
  try {
    var parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    console.log("[PDD Package] invalid store data for " + key);
    return null;
  }
}

function writeJson(key, value) {
  try {
    return $persistentStore.write(JSON.stringify(value), key);
  } catch (error) {
    console.log("[PDD Package] store write failed: " + errorMessage(error));
    return false;
  }
}

function finishJson(status, object, extraHeaders) {
  var body;
  try {
    body = JSON.stringify(object, null, 2);
  } catch (error) {
    status = 500;
    body = JSON.stringify({
      success: false,
      error: "JSON_SERIALIZE_FAILED",
      message: errorMessage(error),
      script_version: SCRIPT_VERSION
    });
  }

  var headers = corsHeaders("application/json; charset=utf-8");
  Object.keys(extraHeaders || {}).forEach(function (name) {
    var value = extraHeaders[name];
    if (value !== null && typeof value !== "undefined") {
      headers[name] = String(value);
    }
  });

  return $done({
    response: {
      status: status,
      headers: headers,
      body: body
    }
  });
}

function corsHeaders(contentType) {
  return {
    "content-type": contentType,
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "*"
  };
}

function parseUrl(url) {
  var matched = String(url).match(/^(https?):\/\/([^\/?#]+)([^?#]*)(?:\?([^#]*))?/i);
  return {
    scheme: matched ? matched[1].toLowerCase() : "https",
    host: matched ? matched[2].toLowerCase() : "",
    path: matched && matched[3] ? matched[3] : "/",
    query: matched && matched[4] ? matched[4] : ""
  };
}

function getQueryParam(query, name) {
  if (!query) return "";
  var parts = String(query).split("&");
  for (var i = 0; i < parts.length; i++) {
    var pair = parts[i].split("=");
    var key = decodeQueryComponent(pair[0] || "");
    if (key === name) {
      return decodeQueryComponent(pair.slice(1).join("=") || "");
    }
  }
  return "";
}

function decodeQueryComponent(value) {
  try {
    return decodeURIComponent(String(value).replace(/\+/g, " "));
  } catch (error) {
    return String(value);
  }
}

function parseJsonSafely(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

function bodyToString(body) {
  if (typeof body === "string") return body;
  if (body === null || typeof body === "undefined") return "";

  // 当前配置未开启 binary-body-mode，正常情况下不会走到这里。
  try {
    if (typeof TextDecoder !== "undefined" && body && typeof body.length === "number") {
      return new TextDecoder("utf-8").decode(body);
    }
  } catch (error) {}

  return String(body);
}

function hashString(value) {
  var hash = 2166136261;
  for (var i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16);
}

function argumentValue(name, fallback) {
  try {
    if ($argument && typeof $argument === "object" && typeof $argument[name] !== "undefined") {
      return $argument[name];
    }
  } catch (error) {}
  return fallback;
}

function booleanValue(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    var normalized = value.toLowerCase().trim();
    if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") return true;
    if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") return false;
  }
  return fallback;
}

function nonNegativeNumber(value, fallback) {
  var parsed = Number(value);
  return isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function numberValue(value, fallback) {
  var parsed = Number(value);
  return isFinite(parsed) ? parsed : fallback;
}

function stringValue(value) {
  return value === null || typeof value === "undefined" ? "" : String(value);
}

function arrayValue(value) {
  return Array.isArray(value) ? value : [];
}

function nullable(value) {
  return typeof value === "undefined" ? null : value;
}

function safeLoonRuntime() {
  var runtime = {};
  try {
    if (typeof $loon === "object" && $loon !== null) {
      var keys = ["appVersion", "version", "build", "buildVersion", "systemVersion"];
      keys.forEach(function (key) {
        if (typeof $loon[key] !== "undefined") runtime[key] = $loon[key];
      });
    } else if (typeof $loon === "string") {
      runtime.description = $loon;
    }
  } catch (error) {}
  return runtime;
}

function errorMessage(error) {
  if (!error) return "Unknown error";
  return error.message ? String(error.message) : String(error);
}
