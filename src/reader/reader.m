/*
 * Runs inside the simulator and answers what is on its screen, over a Unix socket. It reads the
 * frontmost app's whole accessibility tree in one request, where a hit test for each part of the
 * screen takes 30 times as long.
 *
 * Adapted from agent-device's snapshot-bridge, which is adapted from Meta's idb. See LICENSE.
 *
 * A client sends one byte: 't' for the tree as it is, which also lists elements that something
 * covers, or 'v' to hit test each element and mark those as covered. The answer is one JSON object, and
 * then the connection closes.
 */
#import "SnapshotBridgeCapture.h"

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

#import <dlfcn.h>
#import <errno.h>
#import <objc/message.h>
#import <poll.h>
#import <signal.h>
#import <sys/socket.h>
#import <sys/stat.h>
#import <sys/un.h>
#import <unistd.h>

static const NSUInteger kMaxDepth = 128;
static const NSUInteger kMaxNodes = 5000;
static const NSInteger kWebView = 58;
static const int kClientTimeoutSeconds = 2;
static const int kOwnerTimeoutMs = 3000;
// Nothing can stop an accessibility call that the app never answers, so the process ends itself.
// The client then uses serve-sim, and the next command starts a new reader.
static const unsigned kReadTimeoutSeconds = 4;

@protocol ForegroundElement <NSObject>
+ (nullable id<ForegroundElement>)primaryApp;
+ (nullable id<ForegroundElement>)systemApplication;
- (pid_t)pid;
- (CGRect)frame;
@end

static CFTypeRef (*createApplication)(pid_t);
static int (*copyParameterized)(CFTypeRef, int, CFTypeRef, CFTypeRef *);
static int (*copyAtPosition)(CFTypeRef, float, float, CFTypeRef *);
static void (*setRequestingClient)(int);
static NSNumber *(*attributeNumber)(NSString *);
static uint32_t (*valueType)(CFTypeRef);
static Boolean (*valueGet)(CFTypeRef, uint32_t, void *);
static int snapshotAttribute;
static NSArray<NSNumber *> *numbers;
static NSNumber *visiblePointNumber;

// The order of the numbers in `numbers`.
enum { ElementType, AutomationType, Label, Value, Placeholder, Identifier, Frame, Traits, IsElement, AttributeCount };

static BOOL loadRuntime(void)
{
  dlopen("/System/Library/PrivateFrameworks/AXRuntime.framework/AXRuntime", RTLD_NOW);
  createApplication = dlsym(RTLD_DEFAULT, "_AXUIElementCreateAppElementWithPid");
  copyParameterized = dlsym(RTLD_DEFAULT, "AXUIElementCopyParameterizedAttributeValue");
  copyAtPosition = dlsym(RTLD_DEFAULT, "AXUIElementCopyElementAtPosition");
  setRequestingClient = dlsym(RTLD_DEFAULT, "_AXSetRequestingClient");
  attributeNumber = dlsym(RTLD_DEFAULT, "AXAttributeForXCAttribute");
  valueType = dlsym(RTLD_DEFAULT, "AXValueGetType");
  valueGet = dlsym(RTLD_DEFAULT, "AXValueGetValue");
  if (!createApplication || !copyParameterized || !copyAtPosition || !setRequestingClient ||
      !attributeNumber || !valueType || !valueGet || !NSClassFromString(@"AXElement")) return NO;
  snapshotAttribute = attributeNumber(@"kAXXCParameterizedAttributeUserTestingSnapshotParameterized").intValue;
  if (snapshotAttribute <= 0) return NO;
  NSMutableArray *found = [NSMutableArray array];
  for (NSString *name in @[ @"ElementType", @"AutomationType", @"Label", @"Value", @"PlaceholderValue",
                            @"Identifier", @"Frame", @"Traits", @"IsElement" ]) {
    NSNumber *number = attributeNumber([@"kAXXCAttribute" stringByAppendingString:name]);
    if (!number) return NO;
    [found addObject:number];
  }
  numbers = found;
  visiblePointNumber = attributeNumber(@"kAXXCAttributeVisiblePoint");
  // A new simulator can lack a live accessibility server until this is on.
  bool (*enabled)(void) = dlsym(RTLD_DEFAULT, "_AXSApplicationAccessibilityEnabled");
  void (*enable)(bool) = dlsym(RTLD_DEFAULT, "_AXSApplicationAccessibilitySetEnabled");
  if (enabled && enable && !enabled()) enable(true);
  return YES;
}

/** Without it the frontmost app reads as empty. Something else can turn it off between reads. */
static void turnOnAutomation(void)
{
  Class settings = NSClassFromString(@"AXSettings");
  SEL shared = NSSelectorFromString(@"sharedInstance");
  SEL set = NSSelectorFromString(@"setAutomationEnabled:");
  if (![settings respondsToSelector:shared]) return;
  id instance = ((id(*)(id, SEL))objc_msgSend)(settings, shared);
  if ([instance respondsToSelector:set]) ((void (*)(id, SEL, BOOL))objc_msgSend)(instance, set, YES);
}

static id request(id element, NSArray *attributes, NSUInteger depth, NSUInteger nodes, NSError **error)
{
  NSDictionary *options = @{
    @"traverseFromParentsToChildren" : @YES,
    @"attributes" : attributes,
    @"maxDepth" : @(depth),
    @"maxChildren" : @(nodes),
    @"maxArrayCount" : @(nodes),
  };
  // The app answers this request only to the automation client, and that is set for each thread.
  setRequestingClient(2);
  CFTypeRef value = NULL;
  int code = copyParameterized((__bridge CFTypeRef)element, snapshotAttribute, (__bridge CFTypeRef)options, &value);
  id result = CFBridgingRelease(value);
  if (!code && result) return result;
  // SnapshotBridgeCapture.m reads this key to retry a tree that is too deep for one request.
  if (error) *error = [NSError errorWithDomain:@"AXRuntime" code:code userInfo:@{@"accessibility-error" : @(code)}];
  return nil;
}

static BOOL isFinite(CGRect rect)
{
  return isfinite(rect.origin.x) && isfinite(rect.origin.y) && isfinite(rect.size.width) && isfinite(rect.size.height);
}

static id attribute(NSDictionary *node, NSUInteger index)
{
  id value = node[kSnapshotAttributes][numbers[index]];
  return value == NSNull.null ? nil : value;
}

static CGRect frameOf(NSDictionary *node)
{
  id value = attribute(node, Frame);
  CGRect rect = CGRectNull;
  if (!value || valueType((__bridge CFTypeRef)value) != 3 || !valueGet((__bridge CFTypeRef)value, 3, &rect) ||
      !isFinite(rect)) return CGRectNull;
  return rect;
}

/** Where a tap reaches `element`, when its centre belongs to something else. */
static BOOL visiblePoint(id element, CGPoint *point)
{
  if (!visiblePointNumber) return NO;
  NSDictionary *read = request(element, @[ visiblePointNumber ], 0, 0, NULL);
  if (![read isKindOfClass:NSDictionary.class]) return NO;
  id value = read[kSnapshotAttributes][visiblePointNumber];
  if (!value || value == NSNull.null || valueType((__bridge CFTypeRef)value) != 1) return NO;
  // (-1, -1) when no part of it shows.
  return valueGet((__bridge CFTypeRef)value, 1, point) && point->x >= 0 && point->y >= 0;
}

typedef struct {
  __unsafe_unretained id application;
  CGRect screen;
  BOOL verify;
  BOOL remote;
} Reading;

static void collect(NSDictionary *node, BOOL hosted, Reading *reading, NSMutableArray *into)
{
  CGRect frame = frameOf(node);
  CGRect shown = CGRectIntersection(frame, reading->screen);
  BOOL onScreen = !CGRectIsNull(frame) && !CGRectIsEmpty(shown);
  NSArray *children = node[kSnapshotChildren];
  NSString *type = attribute(node, ElementType);
  // Another process draws a web page or a share sheet, and the tree ends here. Home Screen widgets
  // end the same way, but nobody needs to read those.
  hosted = hosted || [attribute(node, AutomationType) isEqual:@(kWebView)] || [type isEqual:@"_UISceneHostingView"];
  if (hosted && onScreen && children.count == 0 && [type isEqual:@"AXRemoteElement"]) reading->remote = YES;
  if (onScreen && [attribute(node, IsElement) boolValue]) {
    CGPoint point = CGPointMake(CGRectGetMidX(shown), CGRectGetMidY(shown));
    BOOL reachable = YES;
    if (reading->verify) {
      id element = SnapshotNodeElement(node);
      CFTypeRef hit = NULL;
      int code = copyAtPosition((__bridge CFTypeRef)reading->application, point.x, point.y, &hit);
      id found = CFBridgingRelease(hit);
      if (code || ![found isEqual:element]) reachable = element && visiblePoint(element, &point);
    }
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    NSArray *names = @[ @"class", @"type", @"label", @"value", @"placeholder", @"id" ];
    for (NSUInteger index = 0; index < names.count; index++) {
      id value = attribute(node, index);
      if ([value isKindOfClass:NSString.class] ||
          ([value isKindOfClass:NSNumber.class] && isfinite([value doubleValue]))) out[names[index]] = value;
    }
    // A string, because JavaScript loses the high bits of a 64-bit number.
    id traits = attribute(node, Traits);
    if ([traits isKindOfClass:NSNumber.class]) out[@"traits"] = [traits stringValue];
    out[@"frame"] = @[ @(frame.origin.x), @(frame.origin.y), @(frame.size.width), @(frame.size.height) ];
    out[@"point"] = @[ @(point.x), @(point.y) ];
    if (!reachable) out[@"covered"] = @YES;
    [into addObject:out];
  }
  for (NSDictionary *child in children) collect(child, hosted, reading, into);
}

static NSDictionary *readScreen(BOOL verify)
{
  turnOnAutomation();
  Class<ForegroundElement> elements = (Class<ForegroundElement>)NSClassFromString(@"AXElement");
  // For a few seconds after the first boot of a simulator, and while apps change, nothing is in front.
  id<ForegroundElement> owner = nil;
  for (int waited = 0; [(owner = [elements primaryApp]) pid] <= 0 && waited < kOwnerTimeoutMs; waited += 50) {
    usleep(50 * 1000);
    turnOnAutomation();
  }
  pid_t pid = [owner pid];
  if (pid <= 0) return @{@"error" : @"no app is in front"};
  // In an iPad window the frames start at the window's corner, so a tap would land elsewhere.
  CGRect window = [owner frame];
  CGRect screen = [[elements systemApplication] frame];
  if (fabs(window.size.width - screen.size.width) > 1 || fabs(window.size.height - screen.size.height) > 1)
    return @{@"error" : @"the app does not fill the screen"};

  id application = CFBridgingRelease(createApplication(pid));
  if (!application) return @{@"error" : @"the app in front has no accessibility element"};
  BOOL truncated = NO;
  NSError *error = nil;
  NSDictionary *tree = captureSnapshotTree(application, kMaxDepth, kMaxNodes, 0,
      ^id(id element, NSUInteger depth, NSUInteger nodes, NSError **failure) {
        return request(element, numbers, depth, nodes, failure);
      }, &truncated, NULL, &error);
  if (!tree) return @{@"error" : error.localizedDescription ?: @"the app gave no accessibility tree"};
  if (truncated) return @{@"error" : @"the accessibility tree is too large"};

  CGRect root = frameOf(tree);
  if (CGRectIsNull(root) || CGRectIsEmpty(root)) return @{@"error" : @"the app reports no screen size"};
  for (NSDictionary *child in tree[kSnapshotChildren]) {
    CGRect frame = frameOf(child);
    if (root.size.width != root.size.height && frame.size.width == root.size.height && frame.size.height == root.size.width)
      return @{@"error" : @"the app is turned on its side"};
  }
  Reading reading = {.application = application, .screen = root, .verify = verify, .remote = NO};
  NSMutableArray *nodes = [NSMutableArray array];
  collect(tree, NO, &reading, nodes);
  if (reading.remote) return @{@"error" : @"another process draws a part of the screen"};
  if ([[elements primaryApp] pid] != pid) return @{@"error" : @"another app came to the front"};
  return @{@"screen" : @{@"width" : @(root.size.width), @"height" : @(root.size.height)}, @"nodes" : nodes};
}

static void answer(int connection)
{
  struct timeval timeout = {.tv_sec = kClientTimeoutSeconds};
  setsockopt(connection, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  setsockopt(connection, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  char mode = 0;
  if (recv(connection, &mode, 1, 0) != 1) return;
  NSDictionary *reply;
  alarm(kReadTimeoutSeconds);
  @try {
    reply = readScreen(mode == 'v');
  } @catch (NSException *exception) {
    reply = @{@"error" : exception.reason ?: @"the accessibility runtime raised an exception"};
  }
  alarm(0);
  NSData *data = [NSJSONSerialization dataWithJSONObject:reply options:0 error:NULL];
  size_t sent = 0;
  while (sent < data.length) {
    ssize_t count = send(connection, (const char *)data.bytes + sent, data.length - sent, 0);
    if (count <= 0 && errno != EINTR) return;
    if (count > 0) sent += (size_t)count;
  }
}

/** Two commands can start a reader at once. The second one leaves the socket to the first. */
static int listenOn(const char *path)
{
  struct sockaddr_un address = {.sun_family = AF_UNIX};
  if (strlcpy(address.sun_path, path, sizeof(address.sun_path)) >= sizeof(address.sun_path)) return -1;
  int probe = socket(AF_UNIX, SOCK_STREAM, 0);
  BOOL served = connect(probe, (struct sockaddr *)&address, sizeof(address)) == 0;
  close(probe);
  if (served) return -1;
  unlink(path);
  int listener = socket(AF_UNIX, SOCK_STREAM, 0);
  umask(0077);
  if (bind(listener, (struct sockaddr *)&address, sizeof(address)) != 0 || listen(listener, 8) != 0) return -1;
  return listener;
}

int main(int argc, const char *argv[])
{
  if (argc != 3) return 2;
  signal(SIGPIPE, SIG_IGN);
  @autoreleasepool {
    if (!loadRuntime()) {
      fprintf(stderr, "This iOS runtime lacks the accessibility functions that the reader needs.\n");
      return 1;
    }
  }
  int listener = listenOn(argv[1]);
  if (listener < 0) return 1;
  int idleMs = atoi(argv[2]) * 1000;
  for (;;) {
    struct pollfd wait = {.fd = listener, .events = POLLIN};
    int ready = poll(&wait, 1, idleMs);
    if (ready < 0 && errno == EINTR) continue;
    if (ready <= 0) break;
    int connection = accept(listener, NULL, NULL);
    if (connection < 0) continue;
    @autoreleasepool {
      answer(connection);
    }
    close(connection);
  }
  unlink(argv[1]);
  return 0;
}
