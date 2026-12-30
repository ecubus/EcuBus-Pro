%module etas

%header %{
#include "adapter.h"
#include <stdexcept>
#include <napi.h>
%}

%include <std_string.i>

%exception {
  try {
    $action
  } catch (const std::exception& error) {
    SWIG_exception_fail(SWIG_RuntimeError, error.what());
  }
}

%typemap(in) (const void* data, size_t length) {
  if (!$input.IsBuffer()) {
    SWIG_exception_fail(SWIG_TypeError, "CAN payload must be a Buffer");
  }
  auto buffer = $input.As<Napi::Buffer<uint8_t>>();
  $1 = buffer.Data();
  $2 = buffer.Length();
}

namespace etas {
  std::string getVersion(const std::string& framework);
  void send(unsigned channel, unsigned id, unsigned flags, const void* data, size_t length);
  void close(unsigned channel);
}

%init %{
  extern void RegisterEtasAsync(Napi::Env, Napi::Object);
  RegisterEtasAsync(env, exports);
%}
